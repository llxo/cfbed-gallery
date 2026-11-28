import { BackendFileRecord, BackendListResponse, DirectoryNode, FilterOptions, GalleryMode, ImageItem } from '@/types';
import { getStoredCdnUrl } from '@/lib/storage';
import { getKnownAspectRatio, saveKnownDimensions } from '@/lib/dimension';
import { buildThumbnailUrl, getThumbnailSettings } from '@/lib/thumbnail';

export class ApiClient {
  private customCdnUrl: string = '';
  private serverApiBase: string = '';

  constructor() {
    this.customCdnUrl = getStoredCdnUrl();
  }

  public setServerApiBase(url: string) {
    this.serverApiBase = url.trim().replace(/\/+$/, '');
  }

  public setCustomCdnUrl(url: string) {
    this.customCdnUrl = url.trim().replace(/\/+$/, '');
  }

  public getUpstreamBaseUrl(): string {
    if (this.customCdnUrl) return this.customCdnUrl;
    if (this.serverApiBase) return this.serverApiBase;
    const envCdn = (import.meta.env.VITE_API_BASE || '').trim().replace(/\/+$/, '');
    return envCdn;
  }

  /**
   * 通用 Request 封装（基于同源 BFF 边缘代理 + HttpOnly 会话 Cookie）
   */
  public async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;

    // 默认请求同源 BFF 边缘路由（自动携带 HttpOnly 会话 Cookie，严防客户端密钥泄露）
    const url = normalizedEndpoint;

    const headers: Record<string, string> = {
      'X-Cfbed-Request': '1',
      ...(options.headers as Record<string, string>),
    };

    const response = await fetch(url, {
      ...options,
      headers,
      credentials: 'include', // 关键：自动携带同源 HttpOnly 签名会话 Cookie
    });

    // 公开模式下由 /api/public/list 成功响应按需同步上游图床直连基地址
    const headerApiBase = response.headers.get('X-Cfbed-Api-Base');
    if (headerApiBase && !this.serverApiBase) {
      this.setServerApiBase(headerApiBase);
    }

    if (!response.ok) {
      let errorMsg = `HTTP 错误 ${response.status}: ${response.statusText}`;
      let errorJson: any = null;
      try {
        errorJson = await response.json();
        if (errorJson.error) errorMsg = errorJson.error;
        else if (errorJson.message) errorMsg = errorJson.message;
      } catch {
        // ignore
      }

      const error: any = new Error(errorMsg);
      error.status = response.status;
      error.data = errorJson;

      if (response.status === 401) {
        error.code = 'UNAUTHORIZED';
      } else if (response.status === 403 && errorMsg.includes('Public browse is disabled')) {
        error.code = 'PUBLIC_BROWSE_DISABLED';
      } else if (response.status === 403 && errorMsg.includes('Directory not allowed')) {
        error.code = 'DIRECTORY_NOT_ALLOWED';
      }

      throw error;
    }

    return response.json();
  }

  /**
   * 将后端原始文件数据扁平化为前端对象
   * 兼顾管理端 (name) 与原生公开接口 (id) 字段定义
   */
  public transformRecord(raw: BackendFileRecord): ImageItem {
    const meta = (raw.metadata || {}) as any;
    const baseUrl = this.getUpstreamBaseUrl();
    const id = raw.name || raw.id || '';

    // 若后端数据自带直接访问地址（例如 S3CdnFileUrl, HfFileUrl, WebDAVPublicUrl 等）直接使用
    let directUrl = meta.S3CdnFileUrl || meta.HfFileUrl || meta.WebDAVPublicUrl || (raw as any).url || '';

    if (!directUrl && id) {
      // 纯粹直连图床：绝不走前端同源代理，逐段安全编码保持斜杠层级
      const safeId = id.includes('/')
        ? id.split('/').map(encodeURIComponent).join('/')
        : encodeURIComponent(id);

      directUrl = baseUrl ? `${baseUrl}/file/${safeId}` : `${safeId}`;
    }

    // 全方位解析各版本图床 API 可能返回的宽高信息（兼容大小写、顶层挂载与字符串格式）
    const rawW =
      meta.Width ??
      meta.width ??
      meta.ImageWidth ??
      meta.imageWidth ??
      (raw as any).Width ??
      (raw as any).width;

    const rawH =
      meta.Height ??
      meta.height ??
      meta.ImageHeight ??
      meta.imageHeight ??
      (raw as any).Height ??
      (raw as any).height;

    let parsedW = rawW !== undefined && rawW !== null && rawW !== '' ? Number(rawW) : undefined;
    let parsedH = rawH !== undefined && rawH !== null && rawH !== '' ? Number(rawH) : undefined;
    if (parsedW !== undefined && (isNaN(parsedW) || parsedW <= 0)) parsedW = undefined;
    if (parsedH !== undefined && (isNaN(parsedH) || parsedH <= 0)) parsedH = undefined;

    let aspectRatio: number | undefined;
    if (parsedW && parsedH) {
      aspectRatio = Number((parsedW / parsedH).toFixed(4));
      // 只要 API 带有准确宽高，立即写入持久记忆池
      saveKnownDimensions(id, directUrl, parsedW, parsedH);
    } else {
      // 若当前返回缺失，优先从历史尺寸记忆池中光速恢复
      aspectRatio = getKnownAspectRatio(id, directUrl);
    }

    const fileType = meta.FileType || (raw as any).fileType || 'image/jpeg';
    const sizeMB = parseFloat(meta.FileSize || (raw as any).fileSize || '0');
    const thumbSettings = getThumbnailSettings();
    const thumbnailUrl = thumbSettings.enabled
      ? buildThumbnailUrl(baseUrl, id, thumbSettings.width, {
          fileType,
          sizeMB,
          sourceWidth: parsedW,
        })
      : undefined;

    return {
      id,
      url: directUrl,
      thumbnailUrl,
      fileName: meta.FileName || (raw as any).fileName || id,
      fileType,
      sizeMB,
      timestamp: Number(meta.TimeStamp || (raw as any).timeStamp || 0),
      tags: Array.isArray(meta.Tags) ? meta.Tags : [],
      directory: meta.Directory || (raw as any).directory || '',
      channelName: meta.ChannelName || (raw as any).channelName,
      width: parsedW,
      height: parsedH,
      aspectRatio,
    };
  }

  /**
   * 根据当前缩略图设置，实时更新已有列表项的 thumbnailUrl（无需重新拉取列表）
   */
  public applyThumbnailSettings(items: ImageItem[]): ImageItem[] {
    const baseUrl = this.getUpstreamBaseUrl();
    const thumbSettings = getThumbnailSettings();
    return items.map((item) => ({
      ...item,
      thumbnailUrl: thumbSettings.enabled
        ? buildThumbnailUrl(baseUrl, item.id, thumbSettings.width, {
            fileType: item.fileType,
            sizeMB: item.sizeMB,
            sourceWidth: item.width,
          })
        : undefined,
    }));
  }

  /**
   * 获取相册列表（支持访客原生 /api/public/list 与管理员 /api/manage/list 双轨）
   */
  public async fetchImages(params: {
    start?: number;
    count?: number;
    filters?: Partial<FilterOptions>;
    mode?: GalleryMode;
    signal?: AbortSignal;
  } = {}): Promise<{
    items: ImageItem[];
    directories: string[];
    allowedDirs?: string[];
    totalCount: number;
    hasMore: boolean;
  }> {
    const { start = 0, count = 100, filters = {}, mode = 'admin', signal } = params;
    const query = new URLSearchParams();

    query.set('start', String(start));
    query.set('count', String(count));

    if (filters.dir) {
      query.set('dir', filters.dir);
    }
    if (filters.search) {
      query.set('search', filters.search);
    }
    if (filters.recursive !== undefined) {
      query.set('recursive', String(filters.recursive));
    }

    let endpoint: string;

    if (mode === 'visitor') {
      // 原生访客接口参数对齐
      query.set('type', filters.fileType || 'image');
      endpoint = `/api/public/list?${query.toString()}`;
    } else {
      // 管理员端
      query.set('fileType', filters.fileType || 'image');
      if (filters.tags && filters.tags.length > 0) {
        query.set('includeTags', filters.tags.join(','));
      }
      endpoint = `/api/manage/list?${query.toString()}`;
    }

    const data = await this.request<BackendListResponse>(endpoint, { signal });
    const items = (data.files || []).map((f) => this.transformRecord(f));
    const directories = data.directories || [];
    const allowedDirs = data.allowedDirs || [];
    const totalCount = data.totalCount || 0;
    const hasMore = start + items.length < totalCount;

    return {
      items,
      directories,
      allowedDirs,
      totalCount,
      hasMore,
    };
  }

  /**
   * 获取目录树（仅管理员模式调用，访客模式使用相册列表自带的 directories）
   */
  public async fetchDirectoryTree(): Promise<DirectoryNode[]> {
    try {
      const data = await this.request<any>('/api/directoryTree');
      if (Array.isArray(data)) {
        return data;
      }
      if (data && Array.isArray(data.children)) {
        return data.children;
      }
      if (data && typeof data === 'object') {
        return Object.keys(data).map((key) => ({
          name: key,
          path: `${key}/`,
          children: data[key]?.children || [],
        }));
      }
      return [];
    } catch (err) {
      console.warn('获取目录树失败，降级使用相册列表返回的 directories', err);
      return [];
    }
  }

  /**
   * 获取标签建议（仅管理员）
   */
  public async fetchTags(): Promise<string[]> {
    try {
      const data = await this.request<{ tags: string[] }>('/api/manage/tags/autocomplete');
      return Array.isArray(data?.tags) ? data.tags : [];
    } catch {
      return [];
    }
  }
}

export const apiClient = new ApiClient();
