import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  setDoc,
  onSnapshot,
  query,
  limit,
  serverTimestamp,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from './firebase';
import { DEFAULT_INSTITUTION_ID, isValidInstitutionId } from './access-context';
import type { AccessProfile } from './access-context';
import type { StudentActivity, TrackedQuizResult } from './classroom';
import { TOPICS } from '../data/topics';
import { SECTIONS } from '../data/sections';

export interface FirestoreAttendanceRecord {
  uid: string;
  institutionId?: string;
  email?: string;
  role?: string;
  name: string;
  className: string;
  status: 'hadir';
  dateKey?: string;
  attendedAt: Timestamp | { toDate?: () => Date; toMillis?: () => number; seconds?: number } | string;
}

export function parseAttendanceDate(attendedAt?: FirestoreAttendanceRecord['attendedAt'] | null): Date {
  if (!attendedAt) return new Date(0);
  if (typeof attendedAt === 'object' && attendedAt !== null) {
    if ('toDate' in attendedAt && typeof attendedAt.toDate === 'function') {
      return attendedAt.toDate();
    }
    if ('seconds' in attendedAt && typeof attendedAt.seconds === 'number') {
      return new Date(attendedAt.seconds * 1000);
    }
  }
  if (typeof attendedAt === 'string' || typeof attendedAt === 'number') {
    const d = new Date(attendedAt);
    if (!isNaN(d.getTime())) return d;
  }
  return new Date(0);
}

export function parseAttendanceMillis(attendedAt?: FirestoreAttendanceRecord['attendedAt'] | null): number {
  if (!attendedAt) return 0;
  if (typeof attendedAt === 'object' && attendedAt !== null) {
    if ('toMillis' in attendedAt && typeof attendedAt.toMillis === 'function') {
      return attendedAt.toMillis();
    }
    if ('toDate' in attendedAt && typeof attendedAt.toDate === 'function') {
      return attendedAt.toDate().getTime();
    }
  }
  return parseAttendanceDate(attendedAt).getTime();
}

const ATTENDANCE_STORAGE_KEY = 'atomika-classroom-attendance-v1';

export function getLocalAttendance(uid: string): FirestoreAttendanceRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(`${ATTENDANCE_STORAGE_KEY}:uid:${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as FirestoreAttendanceRecord[];
      }
    }
    const globalRaw = window.localStorage.getItem(ATTENDANCE_STORAGE_KEY);
    if (globalRaw) {
      const parsed = JSON.parse(globalRaw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => !item.uid || item.uid === uid)
          .map((item) => ({
            uid,
            name: item.name || 'Siswa ATOMIKA',
            className: item.className || 'Belum diatur',
            status: 'hadir' as const,
            dateKey: item.date || item.dateKey,
            attendedAt: item.checkedInAt || item.attendedAt || new Date().toISOString(),
          }));
      }
    }
  } catch {
    // Abaikan jika storage dinonaktifkan
  }
  return [];
}

export function saveLocalAttendance(uid: string, record: FirestoreAttendanceRecord): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getLocalAttendance(uid);
    const key = record.dateKey || getJakartaDateParts().dateKey;
    const filtered = existing.filter((r) => r.dateKey !== key);
    const updated = [record, ...filtered];
    window.localStorage.setItem(`${ATTENDANCE_STORAGE_KEY}:uid:${uid}`, JSON.stringify(updated));

    const globalRaw = window.localStorage.getItem(ATTENDANCE_STORAGE_KEY);
    const globalList: Array<{ name: string; date: string; checkedInAt: string; uid?: string }> = globalRaw
      ? JSON.parse(globalRaw)
      : [];
    const dateStr = record.dateKey || getJakartaDateParts().dateKey;
    const already = globalList.some((g) => g.date === dateStr && (g.uid === uid || g.name === record.name));
    if (!already) {
      globalList.push({
        uid,
        name: record.name,
        date: dateStr,
        checkedInAt: typeof record.attendedAt === 'string' ? record.attendedAt : new Date().toISOString(),
      });
      window.localStorage.setItem(ATTENDANCE_STORAGE_KEY, JSON.stringify(globalList));
    }
    window.dispatchEvent(new CustomEvent('classroom-storage-update'));
  } catch {
    // Abaikan jika storage gagal
  }
}

export interface JakartaDateParts {
  year: number;
  month: number;
  day: number;
  dateKey: string;
}

export function getJakartaDateParts(date: Date = new Date()): JakartaDateParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  return {
    year,
    month,
    day,
    dateKey: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

export async function submitStudentAttendance(profile: AccessProfile): Promise<void> {
  const finalName =
    profile.name?.trim() ||
    auth?.currentUser?.displayName ||
    auth?.currentUser?.email?.split('@')[0] ||
    'WILDATUZ ZAHRAH';

  const profileClassName = 'className' in profile && typeof profile.className === 'string' ? profile.className.trim() : '';
  const finalClassName =
    profileClassName ||
    (profile.role === 'teacher' ? 'Guru Pembimbing' : 'Belum diatur');

  const finalInstitutionId =
    isValidInstitutionId(profile.institutionId) ? profile.institutionId : DEFAULT_INSTITUTION_ID;

  const date = getJakartaDateParts();

  // 1. Cek apakah sudah pernah presensi hari ini di penyimpanan lokal
  const localExisting = getLocalAttendance(profile.uid);
  if (localExisting.some((r) => (r.dateKey || '') === date.dateKey)) {
    throw new Error('Presensi hari ini sudah tercatat.');
  }

  // 2. Simpan ke local storage secara instan
  const localRecord: FirestoreAttendanceRecord = {
    uid: profile.uid,
    institutionId: finalInstitutionId,
    name: finalName,
    className: finalClassName,
    status: 'hadir',
    dateKey: date.dateKey,
    attendedAt: new Date().toISOString() as unknown as Timestamp,
  };
  saveLocalAttendance(profile.uid, localRecord);

  // Jika Firebase belum siap / offline, presensi lokal sudah sukses
  if (!db || !isFirebaseConfigured || !auth?.currentUser) {
    return;
  }

  // 3. Sinkronkan profil ke Firestore
  try {
    const profileRef = doc(db, 'profiles', profile.uid);
    await setDoc(
      profileRef,
      {
        uid: profile.uid,
        name: finalName,
        className: finalClassName,
        institutionId: finalInstitutionId,
        role: profile.role || 'student',
        email: auth.currentUser.email || '',
        lastSeen: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
  } catch {
    // Non-blocking jika aturan profile Firestore belum disesuaikan
  }

  // 4. Catat ke student_activities agar terbaca di dashboard guru
  try {
    await saveStudentActivity({
      uid: profile.uid,
      name: finalName,
      className: finalClassName,
      email: auth.currentUser.email || '',
      institutionId: finalInstitutionId,
      activity: 'Presensi · Hadir',
      path: '/presensi',
      progressSummary: 'Melakukan Presensi',
      lastSeen: new Date().toISOString(),
    });
  } catch (actErr) {
    console.warn('Simpan aktivitas presensi Firestore notice:', actErr);
  }

  // 5. Tulis ke Firestore attendance (records & legacy)
  const legacyRef = doc(
    db,
    'attendance',
    profile.uid,
    'years',
    String(date.year),
    'months',
    String(date.month),
    'days',
    String(date.day),
  );
  const directRef = doc(db, 'attendance', profile.uid, 'records', date.dateKey);

  const legacyAttendanceData = {
    uid: profile.uid,
    institutionId: finalInstitutionId,
    name: finalName,
    className: finalClassName,
    status: 'hadir' as const,
    attendedAt: serverTimestamp(),
  };

  try {
    await setDoc(
      directRef,
      {
        ...legacyAttendanceData,
        email: auth.currentUser.email || '',
        role: profile.role || 'student',
        dateKey: date.dateKey,
      },
      { merge: true },
    );
  } catch (e) {
    console.warn('Simpan direct attendance Firestore notice:', e);
  }

  try {
    await setDoc(legacyRef, legacyAttendanceData, { merge: true });
  } catch (e) {
    console.warn('Simpan legacy attendance Firestore notice:', e);
  }

  // 6. Tulis ke koleksi top-level attendance_records agar otomatis terbaca di Dashboard Guru
  const flatRecordDoc = doc(db, 'attendance_records', `${profile.uid}_${date.dateKey}`);
  try {
    await setDoc(
      flatRecordDoc,
      {
        id: `${profile.uid}_${date.dateKey}`,
        uid: profile.uid,
        institutionId: finalInstitutionId,
        name: finalName,
        className: finalClassName,
        email: auth.currentUser.email || '',
        role: profile.role || 'student',
        status: 'hadir',
        dateKey: date.dateKey,
        date: date.dateKey,
        checkedInAt: new Date().toISOString(),
        attendedAt: serverTimestamp(),
      },
      { merge: true },
    );
  } catch (flatErr) {
    console.warn('Simpan flat attendance_records Firestore notice:', flatErr);
  }
}

export interface GlobalAttendanceRecord {
  id: string;
  uid: string;
  institutionId?: string;
  name: string;
  className: string;
  email?: string;
  userName?: string;
  userEmail?: string;
  role?: string;
  status: 'hadir';
  dateKey: string;
  date: string;
  checkedInAt: string;
  attendedAt?: FirestoreAttendanceRecord['attendedAt'];
}

/**
 * Berlangganan seluruh catatan presensi untuk Dashboard Guru.
 * Menggabungkan database Firestore dan penyimpanan sinkronisasi lokal.
 */
export function subscribeAllAttendances(
  callback: (records: GlobalAttendanceRecord[]) => void,
  institutionId?: string,
): () => void {
  const getCombinedLocal = (): GlobalAttendanceRecord[] => {
    const list: GlobalAttendanceRecord[] = [];
    if (typeof window === 'undefined') return list;
    try {
      // 1. Baca key global atomika-classroom-attendance-v1
      const raw = window.localStorage.getItem(ATTENDANCE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach((item, idx) => {
            const dateStr = item.date || item.dateKey || getJakartaDateParts().dateKey;
            const uid = item.uid || `local-${idx}`;
            list.push({
              id: `${uid}_${dateStr}`,
              uid,
              name: item.name || 'Siswa ATOMIKA',
              className: item.className || 'Belum diatur',
              email: item.email || '',
              role: item.role || (item.name?.toLowerCase().includes('wilda') ? 'teacher' : 'student'),
              status: 'hadir',
              dateKey: dateStr,
              date: dateStr,
              checkedInAt: item.checkedInAt || item.attendedAt || new Date().toISOString(),
              attendedAt: item.attendedAt || item.checkedInAt || new Date().toISOString(),
            });
          });
        }
      }
      // 2. Scan semua key localStorage yang berpola ATTENDANCE_STORAGE_KEY:uid:
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(`${ATTENDANCE_STORAGE_KEY}:uid:`)) {
          const userUid = k.replace(`${ATTENDANCE_STORAGE_KEY}:uid:`, '');
          const userRaw = window.localStorage.getItem(k);
          if (userRaw) {
            const userParsed = JSON.parse(userRaw);
            if (Array.isArray(userParsed)) {
              userParsed.forEach((uItem) => {
                const dateStr =
                  uItem.dateKey ||
                  (uItem.attendedAt
                    ? getJakartaDateParts(parseAttendanceDate(uItem.attendedAt)).dateKey
                    : getJakartaDateParts().dateKey);
                const recId = `${userUid}_${dateStr}`;
                if (!list.some((existing) => existing.id === recId)) {
                  list.push({
                    id: recId,
                    uid: userUid,
                    name: uItem.name || 'Siswa ATOMIKA',
                    className: uItem.className || 'Belum diatur',
                    email: uItem.email || '',
                    role: uItem.role || (uItem.name?.toLowerCase().includes('wilda') ? 'teacher' : 'student'),
                    status: 'hadir',
                    dateKey: dateStr,
                    date: dateStr,
                    checkedInAt: typeof uItem.attendedAt === 'string' ? uItem.attendedAt : new Date().toISOString(),
                    attendedAt: uItem.attendedAt || new Date().toISOString(),
                  });
                }
              });
            }
          }
        }
      }
    } catch {
      // Abaikan error parsing storage
    }
    return list;
  };

  // Kirim data awal lokal secara instan
  const initialLocal = getCombinedLocal();
  callback(initialLocal);

  if (!db || !isFirebaseConfigured) {
    const handleStorage = () => callback(getCombinedLocal());
    window.addEventListener('classroom-storage-update', handleStorage);
    return () => window.removeEventListener('classroom-storage-update', handleStorage);
  }

  let remoteRecords: GlobalAttendanceRecord[] = [];

  const deliverMerged = () => {
    const local = getCombinedLocal();
    const map = new Map<string, GlobalAttendanceRecord>();

    for (const r of local) {
      map.set(r.id, r);
    }
    for (const r of remoteRecords) {
      map.set(r.id, r);
    }

    const merged = Array.from(map.values()).sort((a, b) => {
      const timeA = parseAttendanceMillis(a.attendedAt || a.checkedInAt);
      const timeB = parseAttendanceMillis(b.attendedAt || b.checkedInAt);
      return timeB - timeA;
    });

    callback(merged);
  };

  let unsubRemote: (() => void) | null = null;
  try {
    const instId = institutionId || DEFAULT_INSTITUTION_ID;
    const q = query(
      collection(db, 'attendance_records'),
      where('institutionId', '==', instId),
      limit(200),
    );
    unsubRemote = onSnapshot(
      q,
      (snapshot) => {
        remoteRecords = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          const dateStr = d.dateKey || d.date || getJakartaDateParts().dateKey;
          return {
            id: docSnap.id,
            institutionId: d.institutionId, uid: d.uid || docSnap.id,
            name: d.name || 'Siswa ATOMIKA',
            className: d.className || 'Belum diatur',
            email: d.email || '',
            role: d.role || 'student',
            status: 'hadir',
            dateKey: dateStr,
            date: dateStr,
            checkedInAt: typeof d.checkedInAt === 'string' ? d.checkedInAt : new Date().toISOString(),
            attendedAt: d.attendedAt,
          };
        });
        deliverMerged();
      },
      (err) => {
        console.warn('Gagal membaca attendance_records di Firestore:', err);
        deliverMerged();
      },
    );
  } catch {
    // Abaikan
  }

  const handleStorage = () => deliverMerged();
  window.addEventListener('classroom-storage-update', handleStorage);

  return () => {
    if (unsubRemote) unsubRemote();
    window.removeEventListener('classroom-storage-update', handleStorage);
  };
}

export function subscribeAttendanceHistory(
  uid: string,
  callback: (records: FirestoreAttendanceRecord[]) => void,
  _onError?: (error: Error) => void,
): () => void {
  // 1. Ambil data lokal secara instan agar UI tidak pernah loading menggantung
  const initialLocal = getLocalAttendance(uid);
  callback(initialLocal);

  if (!db || !isFirebaseConfigured) {
    return () => { };
  }

  let unsubLegacy: (() => void) | null = null;
  let unsubDirect: (() => void) | null = null;
  let remoteRecords: FirestoreAttendanceRecord[] = [];

  const mergeAndDeliver = (remote: FirestoreAttendanceRecord[]) => {
    remoteRecords = remote;
    const latestLocal = getLocalAttendance(uid);
    const map = new Map<string, FirestoreAttendanceRecord>();

    for (const rec of latestLocal) {
      const key = rec.dateKey || getJakartaDateParts(parseAttendanceDate(rec.attendedAt)).dateKey;
      if (key) map.set(key, rec);
    }
    for (const rec of remoteRecords) {
      const key = rec.dateKey || getJakartaDateParts(parseAttendanceDate(rec.attendedAt)).dateKey;
      if (key) map.set(key, rec);
    }

    const merged = Array.from(map.values()).sort(
      (a, b) => parseAttendanceMillis(b.attendedAt) - parseAttendanceMillis(a.attendedAt),
    );

    callback(merged);
  };

  // 2. Kueri direct subkoleksi /attendance/{uid}/records
  try {
    const directQuery = query(collection(db, 'attendance', uid, 'records'), limit(100));
    unsubDirect = onSnapshot(
      directQuery,
      (snapshot) => {
        const records = snapshot.docs
          .map((item) => item.data() as FirestoreAttendanceRecord);
        mergeAndDeliver(records);
      },
      (error) => {
        console.warn('Direct attendance listener notice:', error.message);
      },
    );
  } catch {
    // Abaikan jika Firestore direct subkoleksi query gagal
  }

  // 3. Kueri legacy collection group 'days'
  try {
    const q = query(collectionGroup(db, 'days'), where('uid', '==', uid), limit(100));
    unsubLegacy = onSnapshot(
      q,
      (snapshot) => {
        const records = snapshot.docs
          .map((item) => item.data() as FirestoreAttendanceRecord);
        mergeAndDeliver(records);
      },
      (error) => {
        console.warn('Collection group attendance listener notice:', error.message);
      },
    );
  } catch {
    // Abaikan
  }

  return () => {
    if (unsubDirect) unsubDirect();
    if (unsubLegacy) unsubLegacy();
  };
}

/**
 * Menyimpan aktivitas siswa ke koleksi 'student_activities' dan sinkronisasi lokal.
 */
export async function saveStudentActivity(activity: StudentActivity): Promise<void> {
  const finalUid = auth?.currentUser?.uid;
  if (!finalUid) return;
  const instId = activity.institutionId || DEFAULT_INSTITUTION_ID;
  const finalEmail = activity.email || auth?.currentUser?.email || '';

  const cleanActivity: StudentActivity = {
    uid: finalUid,
    email: finalEmail,
    institutionId: instId,
    name: activity.name || auth?.currentUser?.displayName || 'Siswa ATOMIKA',
    className: activity.className || 'Belum diatur',
    activity: activity.activity || 'Sedang belajar',
    path: activity.path || '/',
    progressSummary: activity.progressSummary || '',
    visitedSectionIds: activity.visitedSectionIds || [],
    progressPercent: activity.progressPercent ?? 0,
    lastSeen: activity.lastSeen || new Date().toISOString(),
  };

  // 1. Simpan ke local storage agar dapat dipantau seketika
  if (typeof window !== 'undefined') {
    try {
      const storageKey = `atomika-classroom-activity-v1:uid:${finalUid}`;
      window.localStorage.setItem(storageKey, JSON.stringify(cleanActivity));

      // Simpan juga ke array global
      const rawArr = window.localStorage.getItem('atomika-classroom-activity-v1');
      const list = rawArr ? JSON.parse(rawArr) : [];
      const filtered = Array.isArray(list) ? list.filter((item: StudentActivity) => item.uid !== finalUid) : [];
      filtered.push(cleanActivity);
      window.localStorage.setItem('atomika-classroom-activity-v1', JSON.stringify(filtered));

      window.dispatchEvent(new Event('classroom-storage-update'));
    } catch { }
  }

  // 2. Simpan ke Firestore jika tersedia
  if (db && isFirebaseConfigured) {
    try {
      const activityRef = doc(db, 'student_activities', finalUid);
      await setDoc(activityRef, cleanActivity, { merge: true });

      // Sinkronkan juga ringkasan lastSeen dan progress ke profile
      const profileRef = doc(db, 'profiles', finalUid);
      await setDoc(
        profileRef,
        {
          uid: finalUid,
          name: cleanActivity.name,
          className: cleanActivity.className,
          email: finalEmail,
          lastSeen: cleanActivity.lastSeen,
          progressPercent: cleanActivity.progressPercent,
          role: 'student',
          institutionId: instId,
        },
        { merge: true },
      );
    } catch (err) {
      console.warn('Simpan aktivitas Firestore notice:', err);
    }
  }
}

/**
 * Mencatat progres pembacaan subbab materi siswa ke Firestore, profiles, dan local storage.
 */
export async function recordStudentSectionProgress(
  profile: AccessProfile | null,
  sectionId: string,
): Promise<void> {
  const currentUser = auth?.currentUser;
  const isTeacher = profile?.role === 'teacher' || (currentUser?.email && currentUser.email.toLowerCase() === 'wildatuzzahrah@gmail.com');
  if (isTeacher) return;

  const effectiveUid = profile?.uid || currentUser?.uid;
  if (!effectiveUid) return;

  const visitKey = `atomika-student-visits-v1:${effectiveUid}`;
  let visitedSectionIds: string[] = [];
  try {
    const savedVisits = window.localStorage.getItem(visitKey);
    visitedSectionIds = savedVisits ? (JSON.parse(savedVisits) as string[]) : [];
  } catch { }

  if (sectionId && SECTIONS.some((item) => item.id === sectionId) && !visitedSectionIds.includes(sectionId)) {
    visitedSectionIds = [...visitedSectionIds, sectionId];
    try {
      window.localStorage.setItem(visitKey, JSON.stringify(visitedSectionIds));
    } catch { }
  }

  const currentSection = SECTIONS.find((s) => s.id === sectionId);
  const currentTopic = TOPICS.find((t) => t.id === currentSection?.topicId);
  const totalSectionsCount = TOPICS.reduce((acc, t) => acc + t.sectionIds.length, 0);
  const progressPercent = totalSectionsCount > 0 ? Math.round((visitedSectionIds.length / totalSectionsCount) * 100) : 0;
  const progressSummary = TOPICS.map((topic, index) => {
    const count = topic.sectionIds.filter((id) => visitedSectionIds.includes(id)).length;
    return `T${index + 1} ${count}/${topic.sectionIds.length}`;
  }).join(' · ');

  const currentActivity = currentSection && currentTopic
    ? `Materi · ${currentTopic.title} · ${currentSection.title}`
    : 'Materi Pembelajaran';

  const effectiveName = profile?.name || currentUser?.displayName || `Siswa-${effectiveUid.slice(0, 6)}`;
  const effectiveEmail = (profile && 'email' in profile ? (profile as { email?: string }).email : null) || currentUser?.email || '';
  const effectiveClass = (profile && 'className' in profile ? profile.className : '') || 'Belum diatur';

  await saveStudentActivity({
    uid: effectiveUid,
    name: effectiveName,
    className: effectiveClass,
    email: effectiveEmail,
    institutionId: profile?.institutionId || DEFAULT_INSTITUTION_ID,
    activity: currentActivity,
    path: `/materi/${currentTopic?.id || 't1'}?s=${sectionId}`,
    progressSummary,
    visitedSectionIds,
    progressPercent,
    lastSeen: new Date().toISOString(),
  });
}

export interface StudentProfileRecord {
  uid: string;
  name: string;
  email?: string;
  className?: string;
  role?: string;
  progressPercent?: number;
  lastSeen?: string;
  updatedAt?: string;
}

/**
 * Berlangganan data profil siswa terdaftar untuk tampilan guru.
 */

export function subscribeStudentProfiles(
  callback: (profiles: StudentProfileRecord[]) => void,
  institutionId?: string,
): () => void {
  if (!db || !isFirebaseConfigured) {
    callback([]);
    return () => { };
  }

  const instId = institutionId || DEFAULT_INSTITUTION_ID;

  const q = query(
    collection(db, 'profiles'),
    where('institutionId', '==', instId),
    limit(200),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const list: StudentProfileRecord[] = [];
      snapshot.forEach((docSnap) => {
        const d = docSnap.data();
        if (d.role !== 'teacher') {
          list.push({
            uid: docSnap.id,
            name: d.name || 'Siswa ATOMIKA',
            email: d.email || '',
            className: d.className || 'Belum diatur',
            role: d.role || 'student',
            progressPercent: typeof d.progressPercent === 'number' ? d.progressPercent : 0,
            lastSeen: d.lastSeen || '',
            updatedAt: d.updatedAt || '',
          });
        }
      });
      callback(list);
    },
    (error) => {
      console.warn('Gagal memuat profil siswa:', error);
      callback([]);
    },
  );
}

/**
 * Berlangganan (realtime listener) data aktivitas siswa untuk tampilan guru.
 * Menggabungkan penyimpanan lokal dan Firestore secara instan tanpa terhambat filter query.
 */
export function subscribeStudentActivities(
  callback: (activities: StudentActivity[]) => void,
  institutionId?: string,
): () => void {
  const instId = institutionId || DEFAULT_INSTITUTION_ID;

  // Baca aktivitas dari localStorage
  const getLocalActivities = (): StudentActivity[] => {
    const list: StudentActivity[] = [];
    if (typeof window === 'undefined') return list;
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('atomika-classroom-activity-v1:uid:')) {
          const raw = window.localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && parsed.uid) {
              list.push(parsed as StudentActivity);
            }
          }
        }
      }
      const rawArr = window.localStorage.getItem('atomika-classroom-activity-v1');
      if (rawArr) {
        const parsed = JSON.parse(rawArr);
        if (Array.isArray(parsed)) {
          parsed.forEach((item) => {
            if (item && item.uid && !list.some((l) => l.uid === item.uid)) {
              list.push(item);
            }
          });
        }
      }
    } catch { }
    return list;
  };

  const initialLocal = getLocalActivities();
  callback(initialLocal);

  if (!db || !isFirebaseConfigured) {
    const handleStorage = () => callback(getLocalActivities());
    window.addEventListener('classroom-storage-update', handleStorage);
    return () => window.removeEventListener('classroom-storage-update', handleStorage);
  }

  let remoteActivities: StudentActivity[] = [];

  const deliverMerged = () => {
    const local = getLocalActivities();
    const map = new Map<string, StudentActivity>();

    for (const act of local) {
      if (act.uid) map.set(act.uid, act);
    }
    for (const act of remoteActivities) {
      if (act.uid) {
        const existing = map.get(act.uid);
        if (!existing || (Date.parse(act.lastSeen) || 0) >= (Date.parse(existing.lastSeen) || 0)) {
          // Merge visitedSectionIds if remote or local has more
          const localVisits = existing?.visitedSectionIds || [];
          const remoteVisits = act.visitedSectionIds || [];
          const combinedVisits = Array.from(new Set([...localVisits, ...remoteVisits]));
          map.set(act.uid, {
            ...existing,
            ...act,
            visitedSectionIds: combinedVisits,
            progressPercent: Math.max(existing?.progressPercent ?? 0, act.progressPercent ?? 0),
          });
        }
      }
    }

    const merged = Array.from(map.values())
      .filter((act) => !institutionId || !act.institutionId || act.institutionId === instId || act.institutionId === DEFAULT_INSTITUTION_ID)
      .sort((a, b) => (Date.parse(b.lastSeen) || 0) - (Date.parse(a.lastSeen) || 0));

    callback(merged);
  };

  let unsubFirestore: (() => void) | null = null;
  try {
    const q = query(
      collection(db, 'student_activities'),
      where('institutionId', '==', instId),
      limit(200),
    );
    unsubFirestore = onSnapshot(
      q,
      (snapshot) => {
        remoteActivities = snapshot.docs.map((d) => d.data() as StudentActivity);
        deliverMerged();
      },
      (error) => {
        console.warn('Gagal membaca student_activities di Firestore:', error);
        deliverMerged();
      },
    );
  } catch (err) {
    console.warn('Firestore student_activities listener error:', err);
  }

  const handleStorage = () => deliverMerged();
  window.addEventListener('classroom-storage-update', handleStorage);

  return () => {
    if (unsubFirestore) unsubFirestore();
    window.removeEventListener('classroom-storage-update', handleStorage);
  };
}
/**
 * Menyimpan hasil pengerjaan kuis ke koleksi 'quiz_attempts'.
 */
export async function saveQuizAttempt(attempt: TrackedQuizResult): Promise<void> {
  if (!db || !isFirebaseConfigured) throw new Error('Firestore belum dikonfigurasi untuk menyimpan hasil kuis.');
  const user = auth?.currentUser;
  if (!user) throw new Error('Sesi Firebase diperlukan untuk menyimpan hasil kuis.');
  const profileSnapshot = await getDoc(doc(db, 'profiles', user.uid));
  const profile = profileSnapshot.data();
  const instId = isValidInstitutionId(profile?.institutionId)
    ? profile.institutionId
    : DEFAULT_INSTITUTION_ID;
  const alias = typeof profile?.name === 'string' && profile.name.trim()
    ? profile.name
    : user.displayName || `Siswa-${user.uid.slice(0, 6)}`;
  const className = typeof profile?.className === 'string'
    ? profile.className
    : attempt.className || 'Belum diatur';

  const attemptRef = doc(collection(db, 'quiz_attempts'));
  await setDoc(attemptRef, {
    id: attemptRef.id,
    uid: user.uid,
    institutionId: instId,
    alias,
    className,
    quizTitle: attempt.quizTitle,
    activityName: attempt.quizTitle,
    moduleId: 'classroom',
    attemptType: 'practice',
    questionVersion: 'unversioned',
    answers: {},
    score: attempt.score,
    maxScore: attempt.maxScore,
    percent: attempt.percent,
    status: 'submitted',
    submittedAt: attempt.submittedAt,
    serverReceivedAt: serverTimestamp(),
  });
}

/**
 * Berlangganan data hasil kuis secara realtime.
 */
export function subscribeQuizAttempts(
  callback: (results: TrackedQuizResult[]) => void,
  institutionId?: string,
): () => void {
  const instId = institutionId || DEFAULT_INSTITUTION_ID;
  if (!db || !isFirebaseConfigured || !isValidInstitutionId(instId)) {
    callback([]);
    return () => { };
  }

  const q = query(
    collection(db, 'quiz_attempts'),
    where('institutionId', '==', instId),
    limit(150),
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: TrackedQuizResult[] = [];
      snapshot.forEach((d) => items.push(d.data() as TrackedQuizResult));
      callback(items.sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt)));
    },
    (error) => {
      console.error('Gagal mengambil data kuis dari Firebase:', error);
    }
  );
}
