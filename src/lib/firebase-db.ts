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

  const profileRef = doc(db, 'profiles', profile.uid);
  let savedProfile: Record<string, unknown> | null = null;
  try {
    const profileSnapshot = await getDoc(profileRef);
    if (profileSnapshot.exists()) {
      savedProfile = profileSnapshot.data();
    }
  } catch {
    // Abaikan jika offline / permission
  }

  const finalName =
    (typeof savedProfile?.name === 'string' && savedProfile.name.trim()) ||
    profile.name?.trim() ||
    auth.currentUser.displayName ||
    auth.currentUser.email?.split('@')[0] ||
    'WILDATUZ ZAHRAH';

  const profileClassName = 'className' in profile && typeof profile.className === 'string' ? profile.className.trim() : '';
  const finalClassName =
    (typeof savedProfile?.className === 'string' && savedProfile.className.trim()) ||
    profileClassName ||
    (profile.role === 'teacher' ? 'Guru Pembimbing' : 'Belum diatur');

  const finalInstitutionId =
    (typeof savedProfile?.institutionId === 'string' && isValidInstitutionId(savedProfile.institutionId))
      ? savedProfile.institutionId
      : (isValidInstitutionId(profile.institutionId) ? profile.institutionId : DEFAULT_INSTITUTION_ID);

  // Selalu pastikan profil di Firestore tersinkronisasi agar lolos validasi aturan keamanan lama & baru
  try {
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
    // Abaikan jika gagal
  }

  const date = getJakartaDateParts();

  // 1. Path hierarki lama: /attendance/{uid}/years/{year}/months/{month}/days/{day}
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

  // 2. Path langsung: /attendance/{uid}/records/{dateKey}
  const directRef = doc(db, 'attendance', profile.uid, 'records', date.dateKey);

  // Cek apakah sudah pernah presensi hari ini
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

  // Data presensi kompatibel: HANYA 6 field utama yang diterima aturan lama
  const legacyAttendanceData = {
    uid: profile.uid,
    institutionId: finalInstitutionId,
    name: finalName,
    className: finalClassName,
    status: 'hadir' as const,
    attendedAt: serverTimestamp(),
  };

  // Tulis ke path lama terlebih dahulu (sesuai aturan yang ada di server)
  await setDoc(legacyRef, legacyAttendanceData, { merge: true });

  // Tulis ke directRef sebagai penunjang (non-blocking)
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
  } catch {
    // Non-blocking jika aturan rules di Firebase Console belum diperbarui
  }

  // Catat juga ke aktivitas siswa
  try {
    await saveStudentActivity({
      uid: profile.uid,
      name: finalName,
      className: finalClassName,
      email: auth.currentUser.email || '',
      activity: 'Presensi · Hadir',
      path: '/presensi',
      progressSummary: 'Melakukan Presensi',
      lastSeen: new Date().toISOString(),
    });
  } catch {
    // Non-blocking
  }
}

export function subscribeAttendanceHistory(
  uid: string,
  callback: (records: FirestoreAttendanceRecord[]) => void,
  onError: (error: Error) => void,
): () => void {
  if (!db || !isFirebaseConfigured) {
    callback([]);
    onError(new Error('Firestore belum dikonfigurasi untuk menampilkan riwayat presensi.'));
    return () => {};
  }

  let unsubLegacy: (() => void) | null = null;
  let unsubDirect: (() => void) | null = null;
  let hasSentResult = false;

  const deliver = (records: FirestoreAttendanceRecord[]) => {
    hasSentResult = true;
    callback(records);
  };

  // 1. Coba query subkoleksi langsung /attendance/{uid}/records
  try {
    const directQuery = query(collection(db, 'attendance', uid, 'records'), limit(100));
    unsubDirect = onSnapshot(
      directQuery,
      (snapshot) => {
        const records = snapshot.docs
          .map((item) => item.data() as FirestoreAttendanceRecord)
          .sort((a, b) => (b.attendedAt?.toMillis?.() ?? 0) - (a.attendedAt?.toMillis?.() ?? 0));
        deliver(records);
      },
      () => {
        if (!hasSentResult) {
          deliver([]);
        }
      },
    );
  } catch {
    if (!hasSentResult) {
      deliver([]);
    }
  }

  // 2. Coba juga collection group 'days'
  try {
    const q = query(collectionGroup(db, 'days'), where('uid', '==', uid), limit(100));
    unsubLegacy = onSnapshot(
      q,
      (snapshot) => {
        const records = snapshot.docs
          .map((item) => item.data() as FirestoreAttendanceRecord)
          .sort((a, b) => (b.attendedAt?.toMillis?.() ?? 0) - (a.attendedAt?.toMillis?.() ?? 0));
        deliver(records);
      },
      () => {
        if (!hasSentResult) {
          deliver([]);
        }
      },
    );
  } catch {
    if (!hasSentResult) {
      deliver([]);
    }
  }

  return () => {
    if (unsubDirect) unsubDirect();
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
