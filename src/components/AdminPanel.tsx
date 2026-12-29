import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Check,
  Copy,
  Edit3,
  Eye,
  FolderKanban,
  ImagePlus,
  LogOut,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Tv,
  Upload,
} from 'lucide-react';
import {
  onIdTokenChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  auth,
  googleProvider,
} from '../firebase.ts';
import {
  bulkImportChannelsToFirestore,
  cleanStreamUrlInput,
  compressGalleryImageToDataUrl,
  deleteCategoryFromFirestore,
  deleteChannelFromFirestore,
  ensureDefaultCategoriesInFirestore,
  parseM3uClientFallback,
  reorderChannelInFirestore,
  saveCategoryToFirestore,
  saveChannelToFirestore,
  subscribeAdminCategories,
  subscribeAdminChannels,
  verifyAdminPermission,
} from '../services/firestoreCatalog.ts';
import {
  BRAND_ASSETS,
  type Category,
  type Channel,
  type LiveStatsPayload,
  type StreamType,
  type VideoQuality,
} from '../types.ts';
import { ChannelLogo } from './ChannelLogo.tsx';

interface AdminPanelProps {
  onBackToPlayer: () => void;
}

type AdminTab = 'stats' | 'channels' | 'categories' | 'tools';

const EMPTY_STATS: LiveStatsPayload = {
  activeTotal: 0,
  byChannel: {},
  sessions: [],
  todayViews: 0,
  totalViews: 0,
  last7Days: [],
  todayByChannel: {},
  recentEvents: [],
};

function formatKurdishError(err: unknown, fallback: string): string {
  if (err instanceof Error) {
    if (err.message.trim().startsWith('{')) return fallback;
    return err.message || fallback;
  }
  return fallback;
}

export function AdminPanel({ onBackToPlayer }: AdminPanelProps) {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [idToken, setIdToken] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Dashboard Data
  const [activeTab, setActiveTab] = useState<AdminTab>('stats');
  const [categories, setCategories] = useState<Category[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [stats, setStats] = useState<LiveStatsPayload>(EMPTY_STATS);
  const [wsLive, setWsLive] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Channel Form Modal
  const [editingChannel, setEditingChannel] = useState<Channel | null>(null);
  const [showChannelForm, setShowChannelForm] = useState(false);
  const [chNumber, setChNumber] = useState<string>('1');
  const [streamTestState, setStreamTestState] = useState<{
    status: 'idle' | 'testing' | 'ok' | 'warn' | 'error';
    message: string;
  }>({ status: 'idle', message: '' });
  const [chName, setChName] = useState('');
  const [chStreamUrl, setChStreamUrl] = useState('');
  const [chType, setChType] = useState<StreamType>('live');
  const [chCategoryId, setChCategoryId] = useState('');
  const [chLogoUrl, setChLogoUrl] = useState('');
  const [chQuality, setChQuality] = useState<VideoQuality>('4K');
  const [chDescription, setChDescription] = useState('');
  const [chActive, setChActive] = useState(true);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [savingChannel, setSavingChannel] = useState(false);
  const [reorderingChannelId, setReorderingChannelId] = useState<string | null>(null);
  const [channelFormError, setChannelFormError] = useState<string | null>(null);

  // Category Form
  const [catName, setCatName] = useState('');
  const [catType, setCatType] = useState<StreamType>('live');
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);

  // M3U Bulk Import
  const [m3uUrl, setM3uUrl] = useState('');
  const [m3uText, setM3uText] = useState('');
  const [m3uImporting, setM3uImporting] = useState(false);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 3600);
  };

  // Monitor Firebase Auth state + refresh ID token
  useEffect(() => {
    let active = true;
    const unsubscribe = onIdTokenChanged(auth, async (user) => {
      if (!active) return;
      setFirebaseUser(user);

      if (!user) {
        setIsAuthorizedAdmin(false);
        setIdToken(null);
        setAuthReady(true);
        return;
      }

      try {
        const allowed = await verifyAdminPermission(
          user.uid,
          user.email,
          user.emailVerified
        );
        if (!active) return;
        setIsAuthorizedAdmin(allowed);
        if (allowed) {
          const freshToken = await user.getIdToken();
          if (active) setIdToken(freshToken);
        } else {
          setIdToken(null);
        }
      } catch {
        if (!active) return;
        setIsAuthorizedAdmin(false);
        setIdToken(null);
      } finally {
        if (active) setAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Subscribe to Firestore catalog (categories & channels) when authorized
  useEffect(() => {
    if (!authReady || !isAuthorizedAdmin || !firebaseUser) return;

    void ensureDefaultCategoriesInFirestore().catch(() => {});

    const unsubCategories = subscribeAdminCategories((cats) => {
      setCategories(cats);
    });
    const unsubChannels = subscribeAdminChannels((chs) => {
      setChannels(chs);
    });

    return () => {
      unsubCategories();
      unsubChannels();
    };
  }, [authReady, isAuthorizedAdmin, firebaseUser]);

  // Load live viewer overview & connect Admin WebSocket for real-time telemetry
  useEffect(() => {
    if (!authReady || !isAuthorizedAdmin || !firebaseUser || !idToken) return;

    let cancelled = false;

    const loadOverview = async () => {
      try {
        const freshToken = await firebaseUser.getIdToken(false);
        const resp = await fetch('/api/admin/overview', {
          credentials: 'same-origin',
          headers: {
            Authorization: `Bearer ${freshToken}`,
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!resp.ok) return;
        const data = (await resp.json()) as { stats?: LiveStatsPayload };
        if (!cancelled && data.stats) {
          setStats(data.stats);
        }
      } catch {
        // handled by WS reconnect / wake sync
      }
    };
    void loadOverview();

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws?role=admin&token=${encodeURIComponent(idToken)}`;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        if (cancelled) return;
        setWsLive(true);
        void loadOverview();
      };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            stats?: LiveStatsPayload;
          };
          if (msg.type === 'stats:update' && msg.stats) {
            setStats(msg.stats);
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (cancelled) return;
        setWsLive(false);
        reconnectTimer = window.setTimeout(connect, 2500);
      };
    };

    const handleWakeOrOnline = () => {
      if (cancelled) return;
      if (document.visibilityState === 'visible') {
        void loadOverview();
        if (!ws || (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING)) {
          connect();
        }
      }
    };

    connect();
    document.addEventListener('visibilitychange', handleWakeOrOnline);
    window.addEventListener('online', handleWakeOrOnline);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleWakeOrOnline);
      window.removeEventListener('online', handleWakeOrOnline);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [authReady, isAuthorizedAdmin, firebaseUser, idToken]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-blocked') {
        setAuthError(
          'پەنجەرەی گووگڵ لەلایەن براوزەرەوە ڕێگری لێکرا. تکایە رێگە بە Pop-up بدە و دووبارە کلیک بکە.'
        );
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('چوونەژوورەوە هەڵوەشێنرایەوە. دووبارە هەوڵبدەرەوە.');
      } else {
        setAuthError('نەتوانرا بچیتە ژوورەوە بە هەژماری گووگڵ. تکایە دووبارە هەوڵبدەرەوە.');
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    setIsAuthorizedAdmin(false);
    setIdToken(null);
    setCategories([]);
    setChannels([]);
  };

  const openNewChannelModal = () => {
    setEditingChannel(null);
    const nextNum = channels.length > 0 ? Math.max(...channels.map((c) => c.number)) + 1 : 1;
    setChNumber(String(nextNum));
    setChName('');
    setChStreamUrl('');
    setChType('live');
    setChCategoryId(categories.find((c) => c.type === 'live')?.id || categories[0]?.id || '');
    setChLogoUrl('');
    setChQuality('4K');
    setChDescription('');
    setChActive(true);
    setChannelFormError(null);
    setStreamTestState({ status: 'idle', message: '' });
    setShowChannelForm(true);
  };

  const openEditChannelModal = (ch: Channel) => {
    setEditingChannel(ch);
    setChNumber(String(ch.number));
    setChName(ch.name);
    setChStreamUrl(ch.stream_url);
    setChType(ch.stream_type);
    setChCategoryId(ch.category_id || categories[0]?.id || '');
    setChLogoUrl(ch.logo_url);
    setChQuality(ch.quality);
    setChDescription(ch.description);
    setChActive(ch.is_active === 1);
    setChannelFormError(null);
    setStreamTestState({ status: 'idle', message: '' });
    setShowChannelForm(true);
  };

  const getStreamTestCounterpart = (rawUrl: string): string | null => {
    try {
      const parsed = new URL(rawUrl);
      const p = parsed.pathname.replace(/\/{2,}/g, '/');
      if (/^\/live\/[^/]+\/[^/]+\/\d+\.m3u8$/i.test(p)) {
        parsed.pathname = p.replace(/\.m3u8$/i, '.ts');
        return parsed.href;
      }
      const liveMatch = p.match(/^\/live\/([^/]+)\/([^/]+)\/(\d+)(?:\.ts)?$/i);
      if (liveMatch) {
        parsed.pathname = `/live/${liveMatch[1]}/${liveMatch[2]}/${liveMatch[3]}.m3u8`;
        return parsed.href;
      }
      const rootMatch = p.match(/^\/([^/]+)\/([^/]+)\/(\d+)(?:\.ts)?$/i);
      if (rootMatch) {
        const lower = rootMatch[1].toLowerCase();
        if (lower !== 'movie' && lower !== 'series' && lower !== 'timeshift' && lower !== 'live') {
          parsed.pathname = `/live/${rootMatch[1]}/${rootMatch[2]}/${rootMatch[3]}.m3u8`;
          return parsed.href;
        }
      }
      return null;
    } catch {
      return null;
    }
  };

  const probeStreamViaProxy = async (targetUrl: string): Promise<{ ok: boolean; status: number; format: string }> => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 11000);
    try {
      const resp = await fetch(`/api/stream-proxy?url=${encodeURIComponent(targetUrl)}`, {
        method: 'GET',
        signal: controller.signal,
      });
      const ctype = (resp.headers.get('content-type') || '').toLowerCase();
      void resp.body?.cancel().catch(() => {});
      const format = ctype.includes('mpegurl') || targetUrl.toLowerCase().includes('.m3u8')
        ? 'HLS (.m3u8)'
        : ctype.includes('mp2t') || targetUrl.toLowerCase().endsWith('.ts')
          ? 'MPEG-TS (.ts)'
          : ctype.includes('mp4') || targetUrl.toLowerCase().endsWith('.mp4')
            ? 'MP4'
            : ctype.includes('webm')
              ? 'WebM'
              : ctype.includes('audio')
                ? 'Audio Stream'
                : 'Stream';
      return { ok: resp.ok, status: resp.status, format };
    } finally {
      window.clearTimeout(timeout);
    }
  };

  const handleTestStreamUrl = async () => {
    const cleaned = cleanStreamUrlInput(chStreamUrl);
    if (!/^https?:\/\/.+/i.test(cleaned)) {
      setStreamTestState({
        status: 'error',
        message: 'تکایە بەستەرێکی دروست بنووسە کە بە http:// یان https:// دەست پێبکات.',
      });
      return;
    }
    setChStreamUrl(cleaned);
    setStreamTestState({ status: 'testing', message: 'خەریکی تاقیکردنەوەی پەخشە...' });
    try {
      const first = await probeStreamViaProxy(cleaned);
      if (first.ok) {
        setStreamTestState({
          status: 'ok',
          message: `پەخش چالاکە و خوێندرایەوە ✓ (${first.format})`,
        });
        return;
      }

      // If the exact URL failed, automatically test its Xtream .m3u8 / .ts twin before alerting the user
      const counterpart = getStreamTestCounterpart(cleaned);
      if (counterpart && counterpart !== cleaned) {
        const second = await probeStreamViaProxy(counterpart).catch(() => null);
        if (second?.ok) {
          setStreamTestState({
            status: 'ok',
            message: `پەخش چالاکە ✓ بە شێوەی (${second.format}) لەسەر تیڤی و مۆبایل کاردەکات.`,
          });
          return;
        }
      }

      if (first.status === 403 || first.status === 429 || first.status === 502 || first.status === 504) {
        setStreamTestState({
          status: 'warn',
          message: `سێرڤەری هەور کاتیان سنووردار کراوە (کۆدی ${first.status})، بەڵام ئەگەر لینکەکە کاردەکات دەتوانیت پاشەکەوتی بکەیت و لەسەر تیڤی ڕاستەوخۆ کاردەکات.`,
        });
        return;
      }

      setStreamTestState({
        status: 'error',
        message: `پەخش وەڵامی نەدایەوە (کۆدی ${first.status}). ئەگەر لینکەکە لەسەر تیڤی کاردەکات، هەر دەتوانیت پاشەکەوتی بکەیت.`,
      });
    } catch {
      setStreamTestState({
        status: 'warn',
        message: 'کاتی تاقیکردنەوە لە سێرڤەری هەور تەواو بوو، بەڵام ئەگەر لینکەکە چالاکە دەتوانیت پاشەکەوتی بکەیت و ڕاستەوخۆ لەسەر تیڤی کاردەکات.',
      });
    }
  };

  const handleGalleryLogoUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadingLogo(true);
    setChannelFormError(null);
    try {
      const dataUrl = await compressGalleryImageToDataUrl(file);
      setChLogoUrl(dataUrl);
      showToast('لۆگۆ لە گەلەری مۆبایلەوە ئامادەکرا و لە هەور پاشەکەوت دەبێت.');
    } catch (err) {
      setChannelFormError(formatKurdishError(err, 'بارکردنی وێنە سەرکەوتوو نەبوو.'));
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSaveChannel = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin) return;
    setChannelFormError(null);

    const resolvedCategoryId =
      chCategoryId ||
      categories.find((c) => c.type === chType)?.id ||
      categories[0]?.id ||
      '';

    if (!resolvedCategoryId) {
      setChannelFormError('تکایە سەرەتا پۆلێک دروست بکە یان چاوەڕوانی باربوونی پۆلەکان بکە.');
      return;
    }

    setSavingChannel(true);
    try {
      await saveChannelToFirestore({
        id: editingChannel?.id,
        number: Number(chNumber) || undefined,
        name: chName,
        stream_url: chStreamUrl,
        stream_type: chType,
        category_id: resolvedCategoryId,
        logo_url: chLogoUrl,
        quality: chQuality,
        description: chDescription,
        is_active: chActive,
        existingChannelsCount: channels.length,
      });

      setShowChannelForm(false);
      showToast(
        editingChannel
          ? 'کەناڵ نوێکرایەوە و ڕاستەوخۆ لە هەموو ئامێرەکانی Rebin 4K هاوکاتکرا.'
          : 'کەناڵی نوێ زیادکرا و ڕاستەوخۆ لە Rebin 4K و APK دەرکەوت.'
      );
    } catch (err) {
      setChannelFormError(formatKurdishError(err, 'پاشەکەوتکردن لە داتابەیس سەرکەوتوو نەبوو.'));
    } finally {
      setSavingChannel(false);
    }
  };

  const handleDeleteChannel = async (ch: Channel) => {
    if (!isAuthorizedAdmin) return;
    try {
      await deleteChannelFromFirestore(ch.id);
      showToast(`کەناڵی «${ch.name}» سڕایەوە و لە Rebin 4K لابرا.`);
    } catch (err) {
      showToast(formatKurdishError(err, 'نەتوانرا کەناڵەکە بسڕدرێتەوە.'));
    }
  };

  const handleMoveChannel = async (index: number, delta: number) => {
    if (!isAuthorizedAdmin || reorderingChannelId) return;
    const targetIndex = index + delta;
    const current = channels[index];
    if (!current || targetIndex < 0 || targetIndex >= channels.length) return;

    setReorderingChannelId(current.id);
    try {
      await reorderChannelInFirestore(channels, index, targetIndex);
      showToast(`ڕیزبەندی «${current.name}» گۆڕدرا بۆ #${targetIndex + 1} و ڕاستەوخۆ هاوکاتکرا.`);
    } catch (err) {
      showToast(formatKurdishError(err, 'نەتوانرا ڕیزبەندی کەناڵەکان بگۆڕدرێت.'));
    } finally {
      setReorderingChannelId(null);
    }
  };

  const handleSaveCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin || !catName.trim()) return;
    setSavingCategory(true);
    try {
      await saveCategoryToFirestore({
        id: editingCategory?.id,
        name_ku: catName,
        type: catType,
        sort_order: editingCategory?.sort_order,
        existingCategoriesCount: categories.length,
      });
      setCatName('');
      setEditingCategory(null);
      showToast('پۆل پاشەکەوتکرا و ڕاستەوخۆ هاوکاتکرا.');
    } catch (err) {
      showToast(formatKurdishError(err, 'پاشەکەوتکردنی پۆل سەرکەوتوو نەبوو.'));
    } finally {
      setSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (cat: Category) => {
    if (!isAuthorizedAdmin) return;
    try {
      await deleteCategoryFromFirestore(cat.id, channels);
      showToast(`پۆلی «${cat.name_ku}» سڕایەوە.`);
    } catch (err) {
      showToast(formatKurdishError(err, 'نەتوانرا پۆلەکە بسڕدرێتەوە.'));
    }
  };

  const handleBulkM3uImport = async (e: FormEvent) => {
    e.preventDefault();
    if (!isAuthorizedAdmin || !firebaseUser) return;
    setM3uImporting(true);
    try {
      const cleanedM3uUrl = cleanStreamUrlInput(m3uUrl);
      const rawText = m3uText.trim();
      let itemsToImport: Array<{
        name: string;
        streamUrl: string;
        logoUrl: string;
        groupTitle: string;
        streamType: StreamType;
      }> = [];
      let truncated = false;
      let totalFound = 0;

      if (rawText) {
        // Parse pasted M3U text directly in the browser so every format works immediately
        const allItems = parseM3uClientFallback(rawText);
        totalFound = allItems.length;
        itemsToImport = allItems;
      } else if (cleanedM3uUrl) {
        const freshToken = await firebaseUser.getIdToken(false);
        const resp = await fetch('/api/admin/fetch-m3u', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${freshToken}`,
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            m3uUrl: cleanedM3uUrl,
            m3uContent: '',
          }),
        });
        const data = (await resp.json()) as {
          items?: Array<{
            name: string;
            streamUrl: string;
            logoUrl: string;
            groupTitle: string;
            streamType: StreamType;
          }>;
          totalFound?: number;
          truncated?: boolean;
          error?: string;
        };
        if (!resp.ok || !data.items) {
          showToast(data.error || 'هاوردەکردن سەرکەوتوو نەبوو.');
          return;
        }
        itemsToImport = data.items;
        truncated = Boolean(data.truncated);
        totalFound = data.totalFound || data.items.length;
      } else {
        showToast('تکایە بەستەری M3U یان ناوەڕۆکی M3U بنووسە.');
        return;
      }

      if (itemsToImport.length === 0) {
        showToast('هیچ کەناڵێکی دروست لە لیستی M3U نەدۆزرایەوە.');
        return;
      }

      const importedCount = await bulkImportChannelsToFirestore(
        itemsToImport,
        categories,
        channels.length
      );
      setM3uUrl('');
      setM3uText('');
      showToast(
        truncated
          ? `${importedCount} لە ${totalFound} کەناڵ هاوردەکران و ڕاستەوخۆ هاوکاتکران.`
          : `${importedCount} کەناڵ هاوردەکران و ڕاستەوخۆ هاوکاتکران.`
      );
    } catch (err) {
      showToast(formatKurdishError(err, 'هەڵە لە هاوردەکردنی M3U ڕوویدا.'));
    } finally {
      setM3uImporting(false);
    }
  };

  const categoryMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) map.set(c.id, c.name_ku);
    return map;
  }, [categories]);

  const maxChartViews = useMemo(
    () => Math.max(1, ...stats.last7Days.map((d) => d.views_count)),
    [stats.last7Days]
  );

  // AUTH LOADING GATE
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#09090B] flex items-center justify-center p-6">
        <div className="w-10 h-10 rounded-full border-2 border-[#D4AF37]/25 border-t-[#D4AF37] animate-spin" />
      </div>
    );
  }

  // GOOGLE SIGN-IN GATE
  if (!firebaseUser) {
    return (
      <div className="min-h-screen bg-[#09090B] text-[#F5F2EB] flex flex-col justify-center items-center p-4 sm:p-6">
        <div className="w-full max-w-md rounded-2xl bg-[#14151A] border border-[#D4AF37]/30 p-6 sm:p-8 shadow-2xl space-y-6">
          <div className="flex items-center gap-3">
            <img
              src={BRAND_ASSETS.logo}
              alt="Rebin 4K"
              className="w-12 h-12 rounded-xl object-cover border border-[#D4AF37]/40"
            />
            <div>
              <h1 className="text-lg font-bold text-[#F5D061]">پانێڵی تایبەتی بەڕێوەبەر</h1>
              <p className="text-xs text-[#A1A1AA]">Rebin 4K · هاوکاتکردنی هەوری ٢٤/٧</p>
            </div>
          </div>

          <p className="text-sm text-[#A1A1AA] leading-relaxed">
            بۆ چوونەژوورەوە و بەڕێوەبردنی کەناڵەکانی Rebin 4K، بە هەژماری گووگڵی ڕێگەپێدراو (
            <span dir="ltr" className="text-[#F5D061] font-mono text-xs">
              {BOOTSTRAP_ADMIN_EMAIL}
            </span>
            ) بچۆرە ژوورەوە.
          </p>

          {authError && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-300">
              {authError}
            </div>
          )}

          <button
            type="button"
            disabled={authSubmitting}
            onClick={() => void handleGoogleSignIn()}
            className="w-full min-h-[50px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors flex items-center justify-center gap-2.5 disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>
              {authSubmitting ? 'چاوەڕوانبە...' : 'چوونەژوورەوە بە هەژماری گووگڵ'}
            </span>
          </button>

          <p className="text-xs text-[#71717A] leading-relaxed text-center">
            لە ئایفۆن و کۆمپیوتەر بێ وشەی نهێنی و وەک وێبسایتێکی ٢٤ کاتژمێری کاردەکات.
          </p>
        </div>
      </div>
    );
  }

  // SIGNED IN WITH UNAUTHORIZED GOOGLE ACCOUNT
  if (!isAuthorizedAdmin) {
    return (
      <div className="min-h-screen bg-[#09090B] text-[#F5F2EB] flex flex-col justify-center items-center p-4 sm:p-6">
        <div className="w-full max-w-md rounded-2xl bg-[#14151A] border border-red-500/35 p-6 sm:p-8 shadow-2xl space-y-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/30 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6 text-red-400" />
          </div>
          <div className="space-y-2">
            <h1 className="text-lg font-bold text-[#F5F2EB]">دەسەڵاتی بەڕێوەبەر نییە</h1>
            <p className="text-sm text-[#A1A1AA] leading-relaxed">
              تۆ بەم ئیمەیڵە چوویتەتە ژوورەوە:
              <br />
              <span dir="ltr" className="text-[#F5D061] font-mono text-xs">
                {firebaseUser.email || 'نەناسراو'}
              </span>
            </p>
            <p className="text-xs text-[#71717A] leading-relaxed">
              تەنها هەژماری بەڕێوەبەر (
              <span dir="ltr" className="font-mono text-[#D4D4D8]">
                {BOOTSTRAP_ADMIN_EMAIL}
              </span>
              ) مافی بەڕێوەبردنی کەناڵەکانی هەیە.
            </p>
          </div>
          <div className="flex flex-col gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="w-full min-h-[46px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors"
            >
              دەرچوون و گۆڕینی هەژمار
            </button>
            <button
              type="button"
              onClick={onBackToPlayer}
              className="w-full min-h-[44px] rounded-xl bg-white/5 text-[#D4D4D8] text-sm hover:bg-white/10 transition-colors"
            >
              گەڕانەوە بۆ Rebin 4K
            </button>
          </div>
        </div>
      </div>
    );
  }

  // AUTHENTICATED ADMIN CONSOLE
  return (
    <div className="min-h-screen bg-[#09090B] text-[#F5F2EB] flex flex-col">
      {/* Admin Top Header */}
      <header className="sticky top-0 z-30 bg-[#09090B]/95 backdrop-blur-md border-b border-white/10">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={BRAND_ASSETS.logo}
              alt="Rebin 4K"
              className="w-9 h-9 rounded-lg object-cover border border-[#D4AF37]/40 shrink-0"
            />
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold text-[#F5D061] truncate">
                پانێڵی بەڕێوەبەرایەتی Rebin 4K
              </h1>
              <p className="text-[11px] text-[#A1A1AA] truncate">
                <span dir="ltr">{firebaseUser.email}</span> ·{' '}
                {wsLive ? 'هاوکاتکردنی هەوری ڕاستەوخۆ چالاکە' : 'داتابەیسی هەوری چالاکە'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const adminUrl = `${window.location.origin}/admin`;
                void navigator.clipboard?.writeText(adminUrl).then(() => {
                  showToast('بەستەری تایبەتی پانێڵ کۆپیکرا.');
                });
              }}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-[#14151A] border border-white/15 text-xs font-medium text-[#D4D4D8] hover:border-[#D4AF37] transition-colors flex items-center gap-1.5 whitespace-nowrap"
              title="کۆپیکردنی بەستەری تایبەتی پانێڵ"
            >
              <Copy className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span className="hidden md:inline">کۆپیکردنی بەستەری پانێڵ</span>
            </button>
            <button
              type="button"
              onClick={onBackToPlayer}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#14151A] border border-white/15 text-xs sm:text-sm font-medium text-[#F5F2EB] hover:border-[#D4AF37] transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <Tv className="w-4 h-4 text-[#D4AF37]" />
              <span className="hidden sm:inline">کردنەوەی Rebin 4K</span>
              <span className="sm:hidden">تیڤی</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="min-h-[40px] px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/25 text-xs sm:text-sm font-medium text-red-300 hover:bg-red-500/20 transition-colors flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">چوونەدەرەوە</span>
            </button>
          </div>
        </div>
      </header>

      {/* Toast Notification */}
      {toastMsg && (
        <div className="fixed bottom-6 left-6 z-50 rounded-xl bg-[#14151A] border border-[#D4AF37] px-4 py-3 shadow-2xl flex items-center gap-2.5 text-sm text-[#F5D061]">
          <Check className="w-4 h-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Navigation Tabs (Mobile-Friendly Horizontal Scroll) */}
      <div className="border-b border-white/10 bg-[#0D0E12]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 flex items-center gap-2 overflow-x-auto py-2.5">
          {[
            { id: 'stats' as const, label: 'ئاماری بینەران', icon: BarChart3 },
            { id: 'channels' as const, label: 'بەڕێوەبردنی کەناڵەکان', icon: Tv },
            { id: 'categories' as const, label: 'پۆلەکان', icon: FolderKanban },
            { id: 'tools' as const, label: 'هاوردەکردنی M3U و ئاسایش', icon: ShieldCheck },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[42px] px-4 py-2 rounded-xl text-xs sm:text-sm font-medium flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-[#D4AF37] text-[#09090B]'
                    : 'bg-[#14151A] text-[#A1A1AA] hover:text-[#F5F2EB] border border-white/10'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Admin Workspace */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* TAB 1: LIVE VIEWER STATISTICS */}
        {activeTab === 'stats' && (
          <div className="space-y-6">
            {/* 4 KPI Summary Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-2xl bg-[#14151A] border border-[#D4AF37]/30 p-5">
                <div className="text-xs text-[#A1A1AA]">بینەرانی ئێستا (ڕاستەوخۆ)</div>
                <div className="text-3xl font-bold font-mono-nums text-[#F5D061] mt-2">
                  {stats.activeTotal}
                </div>
                <div className="text-xs text-[#71717A] mt-1">ئامێری پەیوەستبوو لەم ساتەدا</div>
              </div>

              <div className="rounded-2xl bg-[#14151A] border border-white/10 p-5">
                <div className="text-xs text-[#A1A1AA]">بینینەکانی ئەمڕۆ</div>
                <div className="text-3xl font-bold font-mono-nums text-[#F5F2EB] mt-2">
                  {stats.todayViews}
                </div>
                <div className="text-xs text-[#71717A] mt-1">کۆی کردنەوەی کەناڵەکان ئەمڕۆ</div>
              </div>

              <div className="rounded-2xl bg-[#14151A] border border-white/10 p-5">
                <div className="text-xs text-[#A1A1AA]">کۆی گشتی بینینەکان</div>
                <div className="text-3xl font-bold font-mono-nums text-[#F5F2EB] mt-2">
                  {stats.totalViews}
                </div>
                <div className="text-xs text-[#71717A] mt-1">لە سەرەتای کارکردنەوە</div>
              </div>

              <div className="rounded-2xl bg-[#14151A] border border-white/10 p-5">
                <div className="text-xs text-[#A1A1AA]">کەناڵە چالاکەکان</div>
                <div className="text-3xl font-bold font-mono-nums text-[#F5F2EB] mt-2">
                  {channels.filter((c) => c.is_active === 1).length}
                </div>
                <div className="text-xs text-[#71717A] mt-1">
                  لە کۆی {channels.length} ناونیشان
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Per-Channel Live & Daily Stats Table */}
              <div className="lg:col-span-7 rounded-2xl bg-[#14151A] border border-white/10 overflow-hidden">
                <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
                  <h2 className="text-base font-bold text-[#F5F2EB]">بینەرانی هەر کەناڵێک</h2>
                  <span className="text-xs text-[#A1A1AA]">نوێبوونەوەی خۆکار</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-right text-sm">
                    <thead className="bg-[#0D0E12] text-xs text-[#A1A1AA] border-b border-white/10">
                      <tr>
                        <th className="py-3 px-4 font-medium">کەناڵ</th>
                        <th className="py-3 px-4 font-medium">پۆل</th>
                        <th className="py-3 px-4 font-medium text-left">ئێستا</th>
                        <th className="py-3 px-4 font-medium text-left">ئەمڕۆ</th>
                        <th className="py-3 px-4 font-medium text-left">گشتی</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {channels.map((ch) => {
                        const liveNow = stats.byChannel[ch.id] || 0;
                        const todayCount = stats.todayByChannel[ch.id] || 0;
                        return (
                          <tr key={ch.id} className="hover:bg-white/[0.02]">
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-3">
                                <ChannelLogo src={ch.logo_url} name={ch.name} size="sm" />
                                <span className="font-medium text-[#F5F2EB] truncate max-w-[160px]">
                                  {ch.name}
                                </span>
                              </div>
                            </td>
                            <td className="py-3 px-4 text-xs text-[#A1A1AA]">
                              {categoryMap.get(ch.category_id) || 'گشتی'}
                            </td>
                            <td className="py-3 px-4 text-left font-mono-nums font-bold text-[#F5D061]">
                              {liveNow}
                            </td>
                            <td className="py-3 px-4 text-left font-mono-nums text-[#E4E4E7]">
                              {todayCount}
                            </td>
                            <td className="py-3 px-4 text-left font-mono-nums text-[#A1A1AA]">
                              {ch.total_views || todayCount}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 7-Day Daily Chart + Real-Time Activity */}
              <div className="lg:col-span-5 space-y-6">
                <div className="rounded-2xl bg-[#14151A] border border-white/10 p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-bold text-[#F5F2EB]">ئاماری بینینی ٧ ڕۆژی ڕابردوو</h2>
                    <Eye className="w-4 h-4 text-[#D4AF37]" />
                  </div>
                  <div className="grid grid-cols-7 gap-2 items-end h-36 pt-4">
                    {stats.last7Days.map((day) => {
                      const heightPct = Math.max(8, Math.round((day.views_count / maxChartViews) * 100));
                      return (
                        <div key={day.date} className="flex flex-col items-center gap-1.5 h-full justify-end">
                          <span className="text-[11px] font-mono-nums text-[#D4AF37]">
                            {day.views_count}
                          </span>
                          <div className="w-full bg-[#09090B] rounded-lg h-24 flex items-end overflow-hidden border border-white/5">
                            <div
                              className="w-full bg-gradient-to-t from-[#D4AF37] to-[#F5D061] rounded-t-md transition-all duration-300"
                              style={{ height: `${heightPct}%` }}
                            />
                          </div>
                          <span className="text-[10px] font-mono-nums text-[#71717A]">
                            {day.date.slice(5)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Live Viewer Activity Stream */}
                <div className="rounded-2xl bg-[#14151A] border border-white/10 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-bold text-[#F5F2EB]">چالاکی ڕاستەوخۆی بینەران</h2>
                    <Activity className="w-4 h-4 text-[#D4AF37]" />
                  </div>

                  {stats.sessions.length === 0 && stats.recentEvents.length === 0 ? (
                    <p className="text-sm text-[#A1A1AA] py-4 text-center">
                      هێشتا هیچ بینەرێک چالاکی تۆمار نەکردووە.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto">
                      {stats.sessions.map((s) => (
                        <div
                          key={s.sessionId}
                          className="rounded-xl bg-[#09090B] border border-[#D4AF37]/25 px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#F5D061] truncate">
                              {s.channelName ? `سەیری «${s.channelName}» دەکات` : 'لە ناو لیستی سەرەکیدایە'}
                            </div>
                            <div className="text-[#A1A1AA] mt-0.5 font-mono-nums">
                              {s.deviceType} · #{s.sessionId.slice(0, 6)}
                            </div>
                          </div>
                          <span className="text-[#16A34A] font-medium shrink-0">ئێستا</span>
                        </div>
                      ))}

                      {stats.recentEvents.slice(0, 8).map((ev) => (
                        <div
                          key={ev.id}
                          className="rounded-xl bg-[#0D0E12] border border-white/5 px-3.5 py-2 flex items-center justify-between gap-3 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="text-[#E4E4E7] truncate block">{ev.channel_name}</span>
                            <span className="text-[#71717A] font-mono-nums">{ev.device_type}</span>
                          </div>
                          <span className="text-[#71717A] font-mono-nums shrink-0">
                            {new Date(ev.created_at).toLocaleTimeString('en-GB', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: CHANNEL MANAGER */}
        {activeTab === 'channels' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-[#F5F2EB]">بەڕێوەبردنی کەناڵ، فیلم و زنجیرەکان</h2>
                <p className="text-xs text-[#A1A1AA] mt-1">
                  هەموو گۆڕانکارییەکان لە هەور پاشەکەوت دەبن و ڕاستەوخۆ لە وێبسایتی Rebin 4K دەردەکەون.
                </p>
              </div>
              <button
                type="button"
                onClick={openNewChannelModal}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors flex items-center gap-2"
              >
                <Plus className="w-4 h-4" />
                <span>زیادکردنی کەناڵی نوێ</span>
              </button>
            </div>

            {channels.length === 0 ? (
              <div className="rounded-2xl bg-[#14151A] border border-white/10 p-10 text-center space-y-3">
                <p className="text-base font-semibold text-[#F5F2EB]">هێشتا هیچ کەناڵێک زیاد نەکراوە</p>
                <p className="text-sm text-[#A1A1AA]">
                  کەناڵێکی نوێ زیاد بکە یان لە بەشی «هاوردەکردنی M3U» لیستێک بهێنە؛ یەکسەر لە هەموو شاشەکان دەردەکەوێت.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {channels.map((ch, idx) => (
                  <div
                    key={ch.id}
                    className="rounded-2xl bg-[#14151A] border border-white/10 p-4 flex flex-col justify-between gap-4"
                  >
                    <div className="flex items-start gap-3.5">
                      <ChannelLogo src={ch.logo_url} name={ch.name} size="md" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-base font-bold text-[#F5F2EB] truncate">{ch.name}</h3>
                          <span className="text-xs font-mono-nums text-[#D4AF37] shrink-0">
                            #{ch.number}
                          </span>
                        </div>
                        <div className="text-xs text-[#A1A1AA] mt-1 flex items-center gap-1.5">
                          <span>{categoryMap.get(ch.category_id) || 'گشتی'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{ch.quality}</span>
                          <span aria-hidden="true">·</span>
                          <span>{ch.is_active === 1 ? 'چالاک' : 'شاراوە'}</span>
                        </div>
                        <p dir="ltr" className="text-[11px] font-mono text-[#71717A] truncate mt-1.5">
                          {ch.stream_url}
                        </p>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={idx === 0 || reorderingChannelId !== null}
                          onClick={() => void handleMoveChannel(idx, -1)}
                          className="min-h-[40px] min-w-[40px] rounded-xl bg-white/5 hover:bg-[#D4AF37]/20 border border-white/10 hover:border-[#D4AF37]/50 text-[#F5D061] flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          title="بردنە سەرەوە"
                          aria-label={`بردنە سەرەوەی ${ch.name}`}
                        >
                          <ArrowUp className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === channels.length - 1 || reorderingChannelId !== null}
                          onClick={() => void handleMoveChannel(idx, 1)}
                          className="min-h-[40px] min-w-[40px] rounded-xl bg-white/5 hover:bg-[#D4AF37]/20 border border-white/10 hover:border-[#D4AF37]/50 text-[#F5D061] flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
                          title="بردنە خوارەوە"
                          aria-label={`بردنە خوارەوەی ${ch.name}`}
                        >
                          <ArrowDown className="w-4 h-4" />
                        </button>
                        <span className="text-[11px] font-mono-nums text-[#A1A1AA] mr-1">
                          بینەر: {stats.byChannel[ch.id] || 0}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditChannelModal(ch)}
                          className="min-h-[40px] px-3 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-[#F5F2EB] flex items-center gap-1.5"
                        >
                          <Edit3 className="w-3.5 h-3.5 text-[#D4AF37]" />
                          <span>دەستکاری</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteChannel(ch)}
                          className="min-h-[40px] px-3 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-xs font-medium text-red-300 flex items-center gap-1.5"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>سڕینەوە</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: CATEGORIES MANAGER */}
        {activeTab === 'categories' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <form
              onSubmit={handleSaveCategory}
              className="lg:col-span-5 rounded-2xl bg-[#14151A] border border-white/10 p-6 space-y-4"
            >
              <h2 className="text-lg font-bold text-[#F5F2EB]">
                {editingCategory ? 'دەستکاریکردنی پۆل' : 'زیادکردنی پۆلی نوێ'}
              </h2>
              <div>
                <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">
                  ناوی پۆل بە کوردی
                </label>
                <input
                  type="text"
                  required
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="نموونە: کوردی، وەرزش، منداڵان"
                  className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">جۆری بەش</label>
                <select
                  value={catType}
                  onChange={(e) => setCatType(e.target.value as StreamType)}
                  className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                >
                  <option value="live">پەخشی ڕاستەوخۆ</option>
                  <option value="movie">فیلم</option>
                  <option value="series">زنجیرە</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={savingCategory}
                  className="flex-1 min-h-[44px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors disabled:opacity-50"
                >
                  {savingCategory
                    ? 'چاوەڕوانبە...'
                    : editingCategory
                    ? 'نوێکردنەوەی پۆل'
                    : 'زیادکردنی پۆل'}
                </button>
                {editingCategory && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingCategory(null);
                      setCatName('');
                    }}
                    className="min-h-[44px] px-4 rounded-xl bg-white/5 text-sm text-[#D4D4D8]"
                  >
                    پاشگەزبوونەوە
                  </button>
                )}
              </div>
            </form>

            <div className="lg:col-span-7 rounded-2xl bg-[#14151A] border border-white/10 divide-y divide-white/5">
              {categories.map((cat) => (
                <div key={cat.id} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="font-bold text-[#F5F2EB]">{cat.name_ku}</div>
                    <div className="text-xs text-[#A1A1AA] mt-0.5">
                      {cat.type === 'live' ? 'پەخشی ڕاستەوخۆ' : cat.type === 'movie' ? 'فیلم' : 'زنجیرە'}
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono-nums">
                        {channels.filter((c) => c.category_id === cat.id).length} کەناڵ
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCategory(cat);
                        setCatName(cat.name_ku);
                        setCatType(cat.type);
                      }}
                      className="min-h-[40px] px-3 rounded-xl bg-white/5 hover:bg-white/10 text-xs text-[#F5F2EB]"
                    >
                      دەستکاری
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteCategory(cat)}
                      className="min-h-[40px] px-3 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-xs text-red-300"
                    >
                      سڕینەوە
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: BULK M3U IMPORT & CLOUD SECURITY */}
        {activeTab === 'tools' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <form
              onSubmit={handleBulkM3uImport}
              className="rounded-2xl bg-[#14151A] border border-white/10 p-6 space-y-4"
            >
              <div className="flex items-center gap-2.5">
                <Upload className="w-5 h-5 text-[#D4AF37]" />
                <h2 className="text-lg font-bold text-[#F5F2EB]">هاوردەکردنی بەکۆمەڵی لیستی M3U</h2>
              </div>
              <p className="text-xs text-[#A1A1AA] leading-relaxed">
                بەستەری M3U (HTTP یان HTTPS) یان دەقی لیستی کەناڵەکان لێرە دابنێ بۆ ئەوەی تا 300 کەناڵ لە یەک جاردا
                یەکسەر بچنە ناو داتابەیسی هەوری Rebin 4K.
              </p>
              <div>
                <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">بەستەری M3U</label>
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  dir="ltr"
                  value={m3uUrl}
                  onChange={(e) => setM3uUrl(e.target.value)}
                  placeholder="http://example.com/playlist.m3u"
                  className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">یان دەقی M3U</label>
                <textarea
                  dir="ltr"
                  rows={5}
                  value={m3uText}
                  onChange={(e) => setM3uText(e.target.value)}
                  placeholder="#EXTM3U&#10;#EXTINF:-1 group-title=&quot;کوردی&quot;,Kurdsat&#10;https://..."
                  className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-xs font-mono text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={m3uImporting}
                className="w-full min-h-[44px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors disabled:opacity-50"
              >
                {m3uImporting ? 'خەریکی هاوردەکردنە...' : 'هاوردەکردن بۆ ناو Rebin 4K'}
              </button>
            </form>

            {/* Cloud Auth & Permanent Sync Status */}
            <div className="rounded-2xl bg-[#14151A] border border-white/10 p-6 space-y-4">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-[#D4AF37]" />
                <h2 className="text-lg font-bold text-[#F5F2EB]">ئاسایش و داتابەیسی هەوری (٢٤/٧)</h2>
              </div>
              <div className="rounded-xl bg-[#09090B] border border-[#D4AF37]/25 p-4 space-y-2 text-xs">
                <div className="text-[#A1A1AA]">هەژماری بەڕێوەبەری چالاک:</div>
                <div dir="ltr" className="font-mono text-sm text-[#F5D061]">
                  {firebaseUser.email}
                </div>
              </div>
              <p className="text-xs text-[#A1A1AA] leading-relaxed">
                چوونەژوورەوە لە ڕێگەی Google Authentication پارێزراوە و هەموو کەناڵ، پۆل و لۆگۆکان لە
                داتابەیسی هەوری Firebase Firestore پاشەکەوت دەبن؛ لە کاتی نوێکردنەوە یان لەسەر هەر
                ئامێرێکی نوێ ناڕۆن و ڕاستەوخۆ لە وێبسایتەکە لای هەموو بینەران هاوکات دەبن.
              </p>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full min-h-[44px] rounded-xl bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 text-red-300 font-semibold text-sm transition-colors"
              >
                چوونەدەرەوە لە هەژماری گووگڵ
              </button>
            </div>

            {/* 24/7 Website Access for Viewers & Admin */}
            <div className="lg:col-span-2 rounded-2xl bg-[#14151A] border border-[#D4AF37]/30 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-[#F5D061]">
                    وێبسایتی ٢٤ کاتژمێری Rebin 4K بۆ خەڵک و پانێڵی ئایفۆن (iOS)
                  </h2>
                  <p className="text-xs text-[#A1A1AA] mt-1">
                    هەردوو بەشەکە وەک وێبسایتێکی خێرا کاردەکەن بێ پێویستی بە هیچ APK یان بەرنامەیەک:
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(window.location.origin).then(() => {
                        showToast('بەستەری گشتی وێبسایت بۆ خەڵک کۆپیکرا.');
                      });
                    }}
                    className="min-h-[40px] px-4 rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-xs flex items-center gap-2 hover:bg-[#F5D061] transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>کۆپیکردنی بەستەری وێبسایت بۆ خەڵک</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(`${window.location.origin}/admin`).then(() => {
                        showToast('بەستەری تایبەتی پانێڵ کۆپیکرا.');
                      });
                    }}
                    className="min-h-[40px] px-4 rounded-xl bg-white/10 text-[#F5F2EB] font-bold text-xs flex items-center gap-2 hover:bg-white/15 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5 text-[#D4AF37]" />
                    <span>کۆپیکردنی بەستەری پانێڵ</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm text-[#D4D4D8] leading-relaxed">
                <div className="rounded-xl bg-[#09090B] border border-white/10 p-4 space-y-1.5">
                  <div className="text-xs font-bold text-[#D4AF37]">١. وێبسایتی گشتی بۆ خەڵک</div>
                  <p className="text-xs text-[#A1A1AA]">
                    بەستەری سەرەکی <span dir="ltr">Rebin 4K</span> بۆ هەموو کەسە؛ بێ لۆگین و بێ APK لە ئایفۆن،
                    ئەندرۆید، سمارت تیڤی و کۆمپیوتەر ڕاستەوخۆ دەکرێتەوە.
                  </p>
                </div>
                <div className="rounded-xl bg-[#09090B] border border-white/10 p-4 space-y-1.5">
                  <div className="text-xs font-bold text-[#D4AF37]">٢. پانێڵی تایبەتی خۆت (٢٤/٧)</div>
                  <p className="text-xs text-[#A1A1AA]">
                    لە Safari یان هەر براوزەرێکی ئایفۆن و کۆمپیوتەر بەستەری{' '}
                    <span dir="ltr">/admin</span> بکەرەوە؛ تەنها بە هەژماری گووگڵی خۆت پارێزراوە.
                  </p>
                </div>
                <div className="rounded-xl bg-[#09090B] border border-white/10 p-4 space-y-1.5">
                  <div className="text-xs font-bold text-[#D4AF37]">٣. کردنەوەی خێرا لەسەر شاشەی مۆبایل</div>
                  <p className="text-xs text-[#A1A1AA]">
                    هەر کەسێک بیەوێت وێبسایتەکە وەک ئایکۆنێک لەسەر شاشەی ئایفۆن یان ئەندرۆید دابنێت، تەنها{' '}
                    «Add to Home Screen» دەکات.
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* ADD / EDIT CHANNEL MODAL (With Phone Gallery Logo Upload) */}
      {showChannelForm && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl bg-[#14151A] border border-[#D4AF37]/35 shadow-2xl overflow-hidden my-auto">
            <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#F5F2EB]">
                {editingChannel ? 'دەستکاریکردنی کەناڵ' : 'زیادکردنی کەناڵی نوێ'}
              </h2>
              <button
                type="button"
                onClick={() => setShowChannelForm(false)}
                className="text-sm text-[#A1A1AA] hover:text-white"
              >
                داخستن
              </button>
            </div>

            <form onSubmit={handleSaveChannel} className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
              {channelFormError && (
                <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-300">
                  {channelFormError}
                </div>
              )}

              {/* Photo Gallery Logo Upload */}
              <div className="rounded-xl bg-[#09090B] border border-white/10 p-4 flex items-center gap-4">
                <ChannelLogo src={chLogoUrl} name={chName || 'Rebin 4K'} size="lg" />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="text-xs font-medium text-[#D4D4D8]">لۆگۆی کەناڵ</div>
                  <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#09090B] font-semibold text-xs cursor-pointer hover:bg-[#F5D061] transition-colors">
                    {uploadingLogo ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ImagePlus className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {uploadingLogo ? 'خەریکی ئامادەکردنە...' : 'هەڵبژاردن لە گەلەری مۆبایلەوە'}
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleGalleryLogoUpload}
                      className="hidden"
                    />
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={chLogoUrl}
                    onChange={(e) => setChLogoUrl(e.target.value)}
                    placeholder="یان بەستەری لۆگۆ دابنێ (https://...)"
                    className="w-full rounded-lg bg-[#14151A] border border-white/10 px-3 py-1.5 text-base sm:text-xs text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-4 gap-3">
                <div className="col-span-1">
                  <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">ژمارە</label>
                  <input
                    type="number"
                    dir="ltr"
                    min={1}
                    value={chNumber}
                    onChange={(e) => setChNumber(e.target.value)}
                    className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3 py-2.5 text-base sm:text-sm font-mono-nums text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>
                <div className="col-span-3">
                  <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">
                    ناوی کەناڵ یان فیلم
                  </label>
                  <input
                    type="text"
                    required
                    value={chName}
                    onChange={(e) => setChName(e.target.value)}
                    placeholder="نموونە: کوردستان 4K"
                    className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-[#D4D4D8]">
                  بەستەری پەخش (HTTP / HTTPS · M3U8 · TS · MP4 · Xtream)
                </label>
                <div className="flex items-stretch gap-2">
                  <input
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    dir="ltr"
                    required
                    value={chStreamUrl}
                    onChange={(e) => {
                      setChStreamUrl(e.target.value);
                      if (streamTestState.status !== 'idle') {
                        setStreamTestState({ status: 'idle', message: '' });
                      }
                    }}
                    placeholder="http://... یان https://.../live.m3u8"
                    className="flex-1 min-w-0 rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleTestStreamUrl()}
                    disabled={streamTestState.status === 'testing' || !chStreamUrl.trim()}
                    className="px-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-bold text-[#F5D061] whitespace-nowrap shrink-0 disabled:opacity-40"
                  >
                    {streamTestState.status === 'testing' ? 'تاقیکردنەوە...' : 'تاقیکردنەوە'}
                  </button>
                </div>
                {streamTestState.status !== 'idle' && (
                  <p
                    className={`text-xs leading-relaxed ${
                      streamTestState.status === 'ok'
                        ? 'text-[#4ADE80]'
                        : streamTestState.status === 'warn'
                          ? 'text-[#FCD34D]'
                          : streamTestState.status === 'error'
                            ? 'text-[#FCA5A5]'
                            : 'text-[#A1A1AA]'
                    }`}
                  >
                    {streamTestState.message}
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">پۆل</label>
                  <select
                    value={chCategoryId}
                    onChange={(e) => setChCategoryId(e.target.value)}
                    className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name_ku}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">بەش</label>
                  <select
                    value={chType}
                    onChange={(e) => setChType(e.target.value as StreamType)}
                    className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  >
                    <option value="live">پەخشی ڕاستەوخۆ</option>
                    <option value="movie">فیلم</option>
                    <option value="series">زنجیرە</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">کوالێتی</label>
                  <select
                    value={chQuality}
                    onChange={(e) => setChQuality(e.target.value as VideoQuality)}
                    className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                  >
                    <option value="4K">4K Ultra HD</option>
                    <option value="FHD">Full HD</option>
                    <option value="HD">HD</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#D4D4D8] mb-1.5">
                  ڕوونکردنەوە (ئارەزوومەندانە)
                </label>
                <input
                  type="text"
                  value={chDescription}
                  onChange={(e) => setChDescription(e.target.value)}
                  className="w-full rounded-xl bg-[#09090B] border border-white/15 px-3.5 py-2.5 text-base sm:text-sm text-[#F5F2EB] focus:border-[#D4AF37] focus:outline-none"
                />
              </div>

              <label className="flex items-center gap-2.5 cursor-pointer text-sm text-[#E4E4E7]">
                <input
                  type="checkbox"
                  checked={chActive}
                  onChange={(e) => setChActive(e.target.checked)}
                  className="w-4 h-4 accent-[#D4AF37]"
                />
                <span>پیشاندان لە ناو ئەپلیکەیشنی Rebin 4K</span>
              </label>

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="submit"
                  disabled={savingChannel}
                  className="flex-1 min-h-[46px] rounded-xl bg-[#D4AF37] text-[#09090B] font-bold text-sm hover:bg-[#F5D061] transition-colors disabled:opacity-50"
                >
                  {savingChannel ? 'خەریکی پاشەکەوتکردنە...' : 'پاشەکەوتکردن و هاوکاتکردن'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowChannelForm(false)}
                  className="min-h-[46px] px-4 rounded-xl bg-white/5 text-sm text-[#D4D4D8]"
                >
                  پاشگەزبوونەوە
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
