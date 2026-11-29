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

export interface FirestoreAttendanceRecord {
  uid: string;
  institutionId?: string;
  email?: string;
  role?: string;
  name: string;
  className: string;
  status: 'hadir';
  dateKey?: string;
  attendedAt: Timestamp;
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
  if (!db || !isFirebaseConfigured) {
    throw new Error('Firestore belum dikonfigurasi untuk menyimpan presensi.');
  }
  if (!auth?.currentUser || auth.currentUser.uid !== profile.uid) {
    throw new Error('Sesi Firebase tidak cocok dengan akun pengguna.');
  }

  // Ambil profil yang tersimpan atau gunakan fallback aman
  let savedProfile: Record<string, unknown> | null = null;
  try {
    const profileSnapshot = await getDoc(doc(db, 'profiles', profile.uid));
    if (profileSnapshot.exists()) {
      savedProfile = profileSnapshot.data();
    }
  } catch {
    // Abaikan jika offline / permission
  }

  const name =
    (typeof savedProfile?.name === 'string' && savedProfile.name.trim()) ||
    profile.name?.trim() ||
    auth.currentUser.displayName ||
    auth.currentUser.email?.split('@')[0] ||
    'Pengguna ATOMIKA';

  const profileClassName = 'className' in profile && typeof profile.className === 'string' ? profile.className.trim() : '';
  const className =
    (typeof savedProfile?.className === 'string' && savedProfile.className.trim()) ||
    profileClassName ||
    (profile.role === 'teacher' ? 'Guru Pembimbing' : 'Belum diatur');

  const institutionId =
    (typeof savedProfile?.institutionId === 'string' && isValidInstitutionId(savedProfile.institutionId))
      ? savedProfile.institutionId
      : (isValidInstitutionId(profile.institutionId) ? profile.institutionId : DEFAULT_INSTITUTION_ID);

  const profileEmail = 'email' in profile && typeof profile.email === 'string' ? profile.email : '';
  const email = profileEmail || auth.currentUser.email || '';
  const date = getJakartaDateParts();

  // 1. Simpan di subkoleksi langsung /attendance/{uid}/records/{dateKey} (Cepat & terisolasi per murid)
  const directRef = doc(db, 'attendance', profile.uid, 'records', date.dateKey);

  // 2. Simpan juga di subkoleksi hierarki /attendance/{uid}/years/{year}/months/{month}/days/{day} (Kompatibilitas lama)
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

  // Cek apakah sudah presensi hari ini
  try {
    const [existingDirect, existingLegacy] = await Promise.all([
      getDoc(directRef).catch(() => null),
      getDoc(legacyRef).catch(() => null),
    ]);
    if ((existingDirect && existingDirect.exists()) || (existingLegacy && existingLegacy.exists())) {
      throw new Error('Presensi hari ini sudah tercatat.');
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'Presensi hari ini sudah tercatat.') {
      throw err;
    }
  }

  const attendanceData = {
    uid: profile.uid,
    email,
    institutionId,
    name,
    className,
    role: profile.role,
    status: 'hadir' as const,
    dateKey: date.dateKey,
    attendedAt: serverTimestamp(),
  };

  await Promise.all([
    setDoc(directRef, attendanceData, { merge: true }),
    setDoc(legacyRef, attendanceData, { merge: true }),
  ]);
}

export function subscribeAttendanceHistory(
  uid: string,
  callback: (records: FirestoreAttendanceRecord[]) => void,
  onError: (error: Error) => void,
): () => void {
  if (!db || !isFirebaseConfigured) {
    onError(new Error('Firestore belum dikonfigurasi untuk menampilkan riwayat presensi.'));
    return () => {};
  }

  // Prioritaskan langganan langsung ke subkoleksi /attendance/{uid}/records
  // Keunggulan: Tidak membutuhkan Composite Index di Firebase Console dan terisolasi per user
  const directQuery = query(collection(db, 'attendance', uid, 'records'), limit(100));

  let directLoaded = false;
  let unsubLegacy: (() => void) | null = null;

  function tryLegacyCollectionGroup() {
    if (unsubLegacy || !db) return;
    try {
      const q = query(collectionGroup(db, 'days'), where('uid', '==', uid), limit(100));
      unsubLegacy = onSnapshot(
        q,
        (snapshot) => {
          const records = snapshot.docs
            .map((item) => item.data() as FirestoreAttendanceRecord)
            .sort((a, b) => (b.attendedAt?.toMillis?.() ?? 0) - (a.attendedAt?.toMillis?.() ?? 0));
          callback(records);
        },
        (error) => {
          if (!directLoaded) {
            onError(error);
          }
        },
      );
    } catch (e: unknown) {
      if (!directLoaded) {
        onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  }

  const unsubDirect = onSnapshot(
    directQuery,
    (snapshot) => {
      directLoaded = true;
      if (!snapshot.empty) {
        const records = snapshot.docs
          .map((item) => item.data() as FirestoreAttendanceRecord)
          .sort((a, b) => (b.attendedAt?.toMillis?.() ?? 0) - (a.attendedAt?.toMillis?.() ?? 0));
        callback(records);
      } else {
        tryLegacyCollectionGroup();
      }
    },
    (err) => {
      console.warn('Gagal membaca presensi dari records, mencoba fallback:', err);
      tryLegacyCollectionGroup();
    },
  );

  return () => {
    unsubDirect();
    if (unsubLegacy) unsubLegacy();
  };
}

/**
 * Menyimpan aktivitas siswa ke koleksi 'student_activities'.
 */
export async function saveStudentActivity(activity: StudentActivity): Promise<void> {
  if (!db || !isFirebaseConfigured) return;
  if (!activity.uid) throw new Error('UID siswa diperlukan untuk menyimpan aktivitas.');
  if (!auth?.currentUser || auth.currentUser.uid !== activity.uid) {
    throw new Error('Sesi Firebase tidak cocok dengan pemilik aktivitas.');
  }
  const instId = activity.institutionId || DEFAULT_INSTITUTION_ID;
  const activityRef = doc(db, 'student_activities', activity.uid);
  await setDoc(activityRef, { ...activity, institutionId: instId }, { merge: true });

  // Sinkronkan juga ringkasan lastSeen dan progress ke profile
  try {
    const profileRef = doc(db, 'profiles', activity.uid);
    await setDoc(
      profileRef,
      {
        name: activity.name,
        className: activity.className,
        email: activity.email || auth.currentUser.email || '',
        lastSeen: activity.lastSeen,
        progressPercent: activity.progressPercent ?? 0,
        role: 'student',
        institutionId: instId,
      },
      { merge: true },
    );
  } catch {
    // Abaikan kegagalan minor sinkronisasi profil
  }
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
): () => void {
  if (!db || !isFirebaseConfigured) {
    callback([]);
    return () => {};
  }
  const q = query(collection(db, 'profiles'), limit(200));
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
 */
export function subscribeStudentActivities(
  callback: (activities: StudentActivity[]) => void,
  institutionId?: string,
): () => void {
  const instId = institutionId || DEFAULT_INSTITUTION_ID;
  if (!db || !isFirebaseConfigured || !isValidInstitutionId(instId)) {
    callback([]);
    return () => {};
  }

  const q = query(
    collection(db, 'student_activities'),
    where('institutionId', '==', instId),
    limit(100),
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const items: StudentActivity[] = [];
      snapshot.forEach((d) => items.push(d.data() as StudentActivity));
      callback(items.sort((a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen)));
    },
    (error) => {
      console.error('Gagal mengambil data aktivitas dari Firebase:', error);
    }
  );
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
    return () => {};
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
