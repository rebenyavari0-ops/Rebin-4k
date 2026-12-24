import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  OperationType,
  db,
  handleFirestoreError,
} from '../firebase.ts';
import type { Category, Channel, StreamType, VideoQuality } from '../types.ts';

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const SAFE_STREAM_URL_REGEX = /^https?:\/\/.+/i;

export function cleanStreamUrlInput(raw: string): string {
  const sanitized = raw.replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '');
  const lines = sanitized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const picked =
    lines.find((line) => /https?:\/\//i.test(line)) ||
    lines[0] ||
    '';

  let candidate = picked.replace(/^["']+|["']+$/g, '').trim();
  const embeddedMatch = candidate.match(/https?:\/\/[^\s"'<>]+/i);
  if (embeddedMatch) {
    candidate = embeddedMatch[0];
  }
  const pipeIdx = candidate.indexOf('|');
  candidate = (pipeIdx > 0 ? candidate.slice(0, pipeIdx) : candidate).trim();

  if (/^https?:\/\//i.test(candidate)) {
    candidate = candidate
      .replace(/^HTTPS:\/\//i, 'https://')
      .replace(/^HTTP:\/\//i, 'http://');
  } else if (
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) &&
    /^([a-z0-9-]+(\.[a-z0-9-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(candidate)
  ) {
    candidate = `http://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      parsed.pathname = parsed.pathname.replace(/\/{2,}/g, '/');
      candidate = parsed.href;
    }
  } catch {
    // keep cleaned candidate as-is
  }

  return candidate.slice(0, 1000);
}

export function parseM3uClientFallback(content: string): Array<{
  name: string;
  streamUrl: string;
  logoUrl: string;
  groupTitle: string;
  streamType: StreamType;
}> {
  const normalized = content.replace(/^\uFEFF/, '');
  const lines = normalized.split(/\r?\n/);
  const items: Array<{
    name: string;
    streamUrl: string;
    logoUrl: string;
    groupTitle: string;
    streamType: StreamType;
  }> = [];

  const getAttr = (line: string, name: string): string => {
    const re = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s,]+))`, 'i');
    const m = line.match(re);
    return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
  };

  let pending: {
    name: string;
    logoUrl: string;
    groupTitle: string;
    streamType: StreamType;
  } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/[\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF:')) {
      const logoUrl = cleanStreamUrlInput(getAttr(line, 'tvg-logo'));
      const groupTitle = getAttr(line, 'group-title') || 'کوردی';
      const commaIdx = line.lastIndexOf(',');
      const rawName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : 'کەناڵی بێ ناو';
      const lowerGroup = groupTitle.toLowerCase();
      let streamType: StreamType = 'live';
      if (lowerGroup.includes('movie') || lowerGroup.includes('vod') || lowerGroup.includes('فیلم')) {
        streamType = 'movie';
      } else if (lowerGroup.includes('series') || lowerGroup.includes('زنجیرە')) {
        streamType = 'series';
      }
      pending = {
        name: rawName || 'کەناڵی بێ ناو',
        logoUrl: SAFE_STREAM_URL_REGEX.test(logoUrl) ? logoUrl : '',
        groupTitle,
        streamType,
      };
    } else if (!line.startsWith('#')) {
      const cleanedUrl = cleanStreamUrlInput(line);
      if (SAFE_STREAM_URL_REGEX.test(cleanedUrl)) {
        const lowerUrl = cleanedUrl.toLowerCase();
        let streamType: StreamType = pending?.streamType || 'live';
        if (lowerUrl.includes('/movie/')) streamType = 'movie';
        else if (lowerUrl.includes('/series/')) streamType = 'series';

        items.push({
          name: pending?.name || `کەناڵ ${items.length + 1}`,
          streamUrl: cleanedUrl,
          logoUrl: pending?.logoUrl || '',
          groupTitle: pending?.groupTitle || 'کوردی',
          streamType,
        });
      }
      pending = null;
    }
  }

  return items.slice(0, 290);
}

function timestampToIso(value: unknown): string {
  if (value && typeof value === 'object' && 'toDate' in value && typeof (value as Timestamp).toDate === 'function') {
    return (value as Timestamp).toDate().toISOString();
  }
  if (typeof value === 'string' && value) return value;
  return new Date().toISOString();
}

function mapCategoryDoc(id: string, data: DocumentData): Category {
  const typeVal = data.type === 'movie' || data.type === 'series' ? data.type : 'live';
  return {
    id: typeof data.id === 'string' ? data.id : id,
    name_ku: typeof data.name_ku === 'string' ? data.name_ku : 'گشتی',
    slug: typeof data.slug === 'string' ? data.slug : id,
    type: typeVal,
    sort_order: typeof data.sort_order === 'number' ? data.sort_order : 0,
    created_at: timestampToIso(data.createdAt),
  };
}

function mapChannelDoc(id: string, data: DocumentData): Channel {
  const streamType: StreamType =
    data.stream_type === 'movie' || data.stream_type === 'series' ? data.stream_type : 'live';
  const quality: VideoQuality =
    data.quality === 'FHD' || data.quality === 'HD' ? data.quality : '4K';

  return {
    id: typeof data.id === 'string' ? data.id : id,
    number: typeof data.number === 'number' ? data.number : 1,
    name: typeof data.name === 'string' ? data.name : '',
    stream_url: typeof data.stream_url === 'string' ? data.stream_url : '',
    stream_type: streamType,
    category_id: typeof data.category_id === 'string' ? data.category_id : '',
    logo_url: typeof data.logo_url === 'string' ? data.logo_url : '',
    quality,
    description: typeof data.description === 'string' ? data.description : '',
    is_active: Number(data.is_active) === 0 ? 0 : 1,
    total_views: typeof data.total_views === 'number' ? data.total_views : 0,
    created_at: timestampToIso(data.createdAt),
    updated_at: timestampToIso(data.updatedAt),
  };
}

function makeSafeId(prefix: string): string {
  const raw = `${prefix}-${crypto.randomUUID().slice(0, 10)}`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

function sanitizeLogoUrl(raw: string): string {
  const trimmed = raw.trim().slice(0, 65000);
  if (!trimmed) return '';
  if (
    /^https?:\/\/.+/i.test(trimmed) ||
    /^\/uploads\/logos\/[a-zA-Z0-9_.-]+$/.test(trimmed) ||
    /^\/src\/assets\/images\/[a-zA-Z0-9_.-]+$/.test(trimmed) ||
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)
  ) {
    return trimmed;
  }
  return '';
}

export async function verifyAdminPermission(
  uid: string,
  email: string | null | undefined,
  emailVerified: boolean
): Promise<boolean> {
  if (!emailVerified) return false;
  if (email && email.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()) {
    return true;
  }
  const path = `admins/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribePublicCategories(
  onData: (categories: Category[]) => void,
  onSyncError?: (err: unknown) => void
): Unsubscribe {
  const path = 'categories';
  const q = query(
    collection(db, path),
    where('is_active', '==', 1),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapCategoryDoc(d.id, d.data()))
        .sort((a, b) => a.sort_order - b.sort_order);
      onData(items);
    },
    (error) => {
      onSyncError?.(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribePublicChannels(
  onData: (channels: Channel[]) => void,
  onSyncError?: (err: unknown) => void
): Unsubscribe {
  const path = 'channels';
  const q = query(
    collection(db, path),
    where('is_active', '==', 1),
    limit(300)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => mapChannelDoc(d.id, d.data()))
        .sort((a, b) => a.number - b.number);
      onData(items);
    },
    (error) => {
      onSyncError?.(error);
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function fetchPublicCatalogOnce(): Promise<{
  categories: Category[];
  channels: Channel[];
}> {
  let categories: Category[] = [];
  let channels: Channel[] = [];

  try {
    const catSnap = await getDocs(
      query(
        collection(db, 'categories'),
        where('is_active', '==', 1),
        limit(100)
      )
    );
    categories = catSnap.docs
      .map((d) => mapCategoryDoc(d.id, d.data()))
      .sort((a, b) => a.sort_order - b.sort_order);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'categories');
  }

  try {
    const chSnap = await getDocs(
      query(collection(db, 'channels'), where('is_active', '==', 1), limit(300))
    );
    channels = chSnap.docs
      .map((d) => mapChannelDoc(d.id, d.data()))
      .sort((a, b) => a.number - b.number);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'channels');
  }

  return { categories, channels };
}

export function subscribeAdminCategories(
  onData: (categories: Category[]) => void
): Unsubscribe {
  const path = 'categories';
  const q = query(collection(db, path), orderBy('sort_order', 'asc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => mapCategoryDoc(d.id, d.data())));
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribeAdminChannels(
  onData: (channels: Channel[]) => void
): Unsubscribe {
  const path = 'channels';
  const q = query(collection(db, path), orderBy('number', 'asc'), limit(300));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => mapChannelDoc(d.id, d.data())));
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function ensureDefaultCategoriesInFirestore(): Promise<void> {
  const path = 'categories';
  try {
    const existingSnap = await getDocs(query(collection(db, path), limit(1)));
    if (!existingSnap.empty) return;

    const defaults: Array<{
      id: string;
      name_ku: string;
      slug: string;
      type: StreamType;
      sort_order: number;
    }> = [
      { id: 'cat-kurdish', name_ku: 'کوردی', slug: 'kurdish', type: 'live', sort_order: 1 },
      { id: 'cat-sports', name_ku: 'وەرزش', slug: 'sports', type: 'live', sort_order: 2 },
      { id: 'cat-movies', name_ku: 'فیلم', slug: 'movies', type: 'movie', sort_order: 3 },
      { id: 'cat-series', name_ku: 'زنجیرە', slug: 'series', type: 'series', sort_order: 4 },
    ];

    const batch = writeBatch(db);
    for (const item of defaults) {
      batch.set(doc(db, path, item.id), {
        ...item,
        is_active: 1,
        createdAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveCategoryToFirestore(input: {
  id?: string;
  name_ku: string;
  type: StreamType;
  sort_order?: number;
  existingCategoriesCount?: number;
}): Promise<void> {
  const cleanName = input.name_ku.trim().slice(0, 60);
  if (!cleanName) throw new Error('ناوی پۆل پێویستە.');
  const validType: StreamType =
    input.type === 'movie' || input.type === 'series' ? input.type : 'live';

  if (input.id && SAFE_ID_REGEX.test(input.id)) {
    const path = `categories/${input.id}`;
    const sortOrder =
      typeof input.sort_order === 'number'
        ? Math.max(0, Math.min(10000, Math.trunc(input.sort_order)))
        : 0;
    try {
      await updateDoc(doc(db, 'categories', input.id), {
        name_ku: cleanName,
        type: validType,
        sort_order: sortOrder,
      });
      return;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  const newId = makeSafeId('cat');
  const slug = `cat-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const sortOrder = Math.max(
    1,
    Math.min(10000, Math.trunc(input.sort_order ?? (input.existingCategoriesCount ?? 0) + 1))
  );
  const path = `categories/${newId}`;
  try {
    await setDoc(doc(db, 'categories', newId), {
      id: newId,
      name_ku: cleanName,
      slug,
      type: validType,
      sort_order: sortOrder,
      is_active: 1,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCategoryFromFirestore(
  categoryId: string,
  channelsInCategory: Channel[]
): Promise<void> {
  const path = `categories/${categoryId}`;
  try {
    const batch = writeBatch(db);
    for (const ch of channelsInCategory) {
      if (ch.category_id === categoryId) {
        batch.delete(doc(db, 'channels', ch.id));
      }
    }
    batch.delete(doc(db, 'categories', categoryId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveChannelToFirestore(input: {
  id?: string;
  number?: number;
  name: string;
  stream_url: string;
  stream_type: StreamType;
  category_id: string;
  logo_url?: string;
  quality?: VideoQuality;
  description?: string;
  is_active?: boolean;
  existingChannelsCount?: number;
}): Promise<void> {
  const cleanName = input.name.trim().slice(0, 100);
  const cleanUrl = cleanStreamUrlInput(input.stream_url);
  if (!cleanName) throw new Error('ناوی کەناڵ پێویستە.');
  if (cleanUrl.length < 8 || !SAFE_STREAM_URL_REGEX.test(cleanUrl)) {
    throw new Error('بەستەری پەخش دەبێت بە http:// یان https:// دەست پێبکات.');
  }
  if (!input.category_id || !SAFE_ID_REGEX.test(input.category_id)) {
    throw new Error('تکایە پۆلێک هەڵبژێرە.');
  }

  const cleanType: StreamType =
    input.stream_type === 'movie' || input.stream_type === 'series' ? input.stream_type : 'live';
  const cleanQuality: VideoQuality =
    input.quality === 'FHD' || input.quality === 'HD' ? input.quality : '4K';
  const cleanNumber = Math.max(
    1,
    Math.min(99999, Math.trunc(Number(input.number) || (input.existingChannelsCount ?? 0) + 1))
  );
  const cleanLogo = sanitizeLogoUrl(input.logo_url || '');
  const cleanDesc = (input.description || '').trim().slice(0, 500);
  const cleanActive = input.is_active === false ? 0 : 1;

  if (input.id && SAFE_ID_REGEX.test(input.id)) {
    const path = `channels/${input.id}`;
    try {
      await updateDoc(doc(db, 'channels', input.id), {
        number: cleanNumber,
        name: cleanName,
        stream_url: cleanUrl,
        stream_type: cleanType,
        category_id: input.category_id,
        logo_url: cleanLogo,
        quality: cleanQuality,
        description: cleanDesc,
        is_active: cleanActive,
        updatedAt: serverTimestamp(),
      });
      return;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  }

  const newId = makeSafeId('ch');
  const path = `channels/${newId}`;
  try {
    await setDoc(doc(db, 'channels', newId), {
      id: newId,
      number: cleanNumber,
      name: cleanName,
      stream_url: cleanUrl,
      stream_type: cleanType,
      category_id: input.category_id,
      logo_url: cleanLogo,
      quality: cleanQuality,
      description: cleanDesc,
      is_active: cleanActive,
      total_views: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteChannelFromFirestore(channelId: string): Promise<void> {
  const path = `channels/${channelId}`;
  try {
    await deleteDoc(doc(db, 'channels', channelId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function reorderChannelInFirestore(
  orderedChannels: Channel[],
  fromIndex: number,
  toIndex: number
): Promise<void> {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= orderedChannels.length ||
    toIndex >= orderedChannels.length ||
    fromIndex === toIndex
  ) {
    return;
  }

  const nextList = [...orderedChannels];
  const [moved] = nextList.splice(fromIndex, 1);
  if (!moved) return;
  nextList.splice(toIndex, 0, moved);

  const updates = nextList
    .map((ch, idx) => ({ id: ch.id, prevNumber: ch.number, nextNumber: Math.min(99999, idx + 1) }))
    .filter((item) => SAFE_ID_REGEX.test(item.id) && item.prevNumber !== item.nextNumber);

  if (updates.length === 0) return;

  try {
    for (let i = 0; i < updates.length; i += 400) {
      const chunk = updates.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const item of chunk) {
        batch.update(doc(db, 'channels', item.id), {
          number: item.nextNumber,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'channels');
  }
}

export async function bulkImportChannelsToFirestore(
  items: Array<{
    name: string;
    streamUrl: string;
    logoUrl: string;
    groupTitle: string;
    streamType: StreamType;
  }>,
  existingCategories: Category[],
  existingChannelsCount: number
): Promise<number> {
  const catMap = new Map(existingCategories.map((c) => [c.name_ku.toLowerCase(), c.id]));
  let fallbackCatId = existingCategories[0]?.id;

  const newCatsToCreate: Array<{
    id: string;
    name_ku: string;
    slug: string;
    type: StreamType;
    sort_order: number;
  }> = [];

  let nextSort = existingCategories.length + 1;
  for (const item of items) {
    const groupName = (item.groupTitle || 'کوردی').trim().slice(0, 60) || 'کوردی';
    const key = groupName.toLowerCase();
    if (!catMap.has(key)) {
      const catId = makeSafeId('cat');
      catMap.set(key, catId);
      if (!fallbackCatId) fallbackCatId = catId;
      newCatsToCreate.push({
        id: catId,
        name_ku: groupName,
        slug: `cat-${Date.now()}-${nextSort}`,
        type: item.streamType,
        sort_order: nextSort++,
      });
    }
  }

  try {
    if (newCatsToCreate.length > 0) {
      const catBatch = writeBatch(db);
      for (const c of newCatsToCreate) {
        catBatch.set(doc(db, 'categories', c.id), {
          ...c,
          is_active: 1,
          createdAt: serverTimestamp(),
        });
      }
      await catBatch.commit();
    }

    let imported = 0;
    let nextNum = existingChannelsCount + 1;
    const validItems = items
      .map((item) => ({
        ...item,
        streamUrl: cleanStreamUrlInput(item.streamUrl),
      }))
      .filter(
        (item) =>
          item.name.trim().length >= 1 &&
          item.streamUrl.length >= 8 &&
          SAFE_STREAM_URL_REGEX.test(item.streamUrl)
      );

    for (let i = 0; i < validItems.length; i += 350) {
      const chunk = validItems.slice(i, i + 350);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const groupKey = (item.groupTitle || 'کوردی').trim().toLowerCase();
        const catId = catMap.get(groupKey) || fallbackCatId;
        if (!catId) continue;

        const chId = makeSafeId('ch');
        const cleanName = item.name.trim().slice(0, 100);
        const cleanUrl = item.streamUrl;
        const cleanLogo = sanitizeLogoUrl(item.logoUrl || '');
        const cleanQuality: VideoQuality = cleanName.includes('4K') ? '4K' : 'FHD';

        batch.set(doc(db, 'channels', chId), {
          id: chId,
          number: Math.min(99999, nextNum++),
          name: cleanName,
          stream_url: cleanUrl,
          stream_type: item.streamType,
          category_id: catId,
          logo_url: cleanLogo,
          quality: cleanQuality,
          description: '',
          is_active: 1,
          total_views: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        imported += 1;
      }
      await batch.commit();
    }

    return imported;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'channels');
  }
}

export async function compressGalleryImageToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('تکایە فایلی وێنە هەڵبژێرە.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('نەتوانرا وێنەکە بخوێنرێتەوە.'));
      el.src = objectUrl;
    });

    const maxSide = 160;
    const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round((img.width || maxSide) * scale));
    const height = Math.max(1, Math.round((img.height || maxSide) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('هەڵە لە ئامادەکردنی وێنەدا ڕوویدا.');
    ctx.drawImage(img, 0, 0, width, height);

    let dataUrl = canvas.toDataURL('image/webp', 0.8);
    if (dataUrl.length > 55000 || !dataUrl.startsWith('data:image/webp')) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    }
    if (dataUrl.length > 60000) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.5);
    }
    if (dataUrl.length > 64000) {
      throw new Error('قەبارەی وێنەکە زۆر گەورەیە، تکایە وێنەیەکی بچووکتر هەڵبژێرە.');
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
