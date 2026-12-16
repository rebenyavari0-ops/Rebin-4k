export type StreamType = 'live' | 'movie' | 'series';
export type VideoQuality = '4K' | 'FHD' | 'HD';

export interface Category {
  id: string;
  name_ku: string;
  slug: string;
  type: StreamType;
  sort_order: number;
  created_at: string;
}

export interface Channel {
  id: string;
  number: number;
  name: string;
  stream_url: string;
  stream_type: StreamType;
  category_id: string;
  logo_url: string;
  quality: VideoQuality;
  description: string;
  is_active: number;
  total_views: number;
  created_at: string;
  updated_at: string;
  source?: 'official' | 'm3u' | 'xtream';
  groupTitle?: string;
}

export interface ActiveViewerSession {
  sessionId: string;
  deviceType: string;
  channelId: string | null;
  channelName: string | null;
  connectedAt: string;
  lastActiveAt: string;
}

export interface DailyStatPoint {
  date: string;
  views_count: number;
}

export interface ViewerEventRecord {
  id: string;
  session_id: string;
  device_type: string;
  channel_id: string | null;
  channel_name: string;
  action: string;
  created_at: string;
}

export interface LiveStatsPayload {
  activeTotal: number;
  byChannel: Record<string, number>;
  sessions: ActiveViewerSession[];
  todayViews: number;
  totalViews: number;
  last7Days: DailyStatPoint[];
  todayByChannel: Record<string, number>;
  recentEvents: ViewerEventRecord[];
}

export type PlayerSection = 'home' | 'live' | 'movies' | 'series' | 'favorites';

export const BRAND_ASSETS = {
  logo: '/assets/aistudio/IMG_4374_f4bb51a5.jpeg',
  heroCinema: '/src/assets/images/hero_kurdish_cinema_1797363224948.jpg',
  posterDrama: '/src/assets/images/poster_kurdish_drama_1797363226079.jpg',
  posterAction: '/src/assets/images/poster_action_4k_1797363224094.jpg',
  posterSports: '/src/assets/images/poster_sports_stadium_1797363226559.jpg',
} as const;
