import {
  collection,
  doc,
  onSnapshot,
  limit,
  query,
  where,
  serverTimestamp,
  setDoc,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../lib/firebase';
import { DEFAULT_INSTITUTION_ID } from '../lib/access-context';
import { saveStudentActivity } from '../lib/firebase-db';
import { readJsonStorage, writeJsonStorage } from '../lib/safe-storage';
import type { TopicId } from '../types';

export type AttemptType = 'diagnostic' | 'practice' | 'unknown';

export interface TeacherQuizAttempt {
  id: string;
  uid: string | null;
  email?: string | null;
  alias: string;
  className?: string | null;
  institutionId?: string | null;
  moduleId: string | null;
  activityName: string;
  attemptType: AttemptType;
  questionVersion: string | null;
  score: number | null;
  maxScore: number | null;
  percent: number | null;
  answers: Record<string, string> | null;
  elapsedSeconds?: number | null;
  status?: 'in_progress' | 'submitted' | null;
  submittedAt?: string | null;
  serverReceivedAt: Date | null;
}

export interface AttemptFeed {
  status: 'loading' | 'empty' | 'ready' | 'error';
  attempts: TeacherQuizAttempt[];
  updatedAt: Date | null;
  error?: string;
}

const QUIZ_ATTEMPTS_STORAGE_KEY = 'atomika-classroom-attempts-v1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeAnswers(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  );
}

function normalizeServerTime(value: unknown): Date | null {
  if (value && typeof value === 'object' && 'toDate' in value) {
    const toDate = (value as Timestamp).toDate;
    if (typeof toDate === 'function') {
      const date = toDate.call(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }
  }
  return null;
}

function normalizeAttempt(id: string, value: Record<string, unknown>): TeacherQuizAttempt {
  const attemptType = value.attemptType === 'diagnostic' || value.attemptType === 'practice'
    ? value.attemptType
    : 'unknown';

  return {
    id,
    uid: typeof value.uid === 'string' ? value.uid : null,
    email: typeof value.email === 'string' ? value.email : null,
    alias: typeof value.alias === 'string'
      ? value.alias
      : typeof value.uid === 'string'
        ? `Siswa-${value.uid.slice(0, 6)}`
        : 'Siswa tanpa alias',
    className: typeof value.className === 'string' ? value.className : null,
    institutionId: typeof value.institutionId === 'string' ? value.institutionId : null,
    moduleId: typeof value.moduleId === 'string' ? value.moduleId : null,
    activityName: typeof value.activityName === 'string'
      ? value.activityName
      : typeof value.quizTitle === 'string'
        ? value.quizTitle
        : 'Aktivitas tidak diketahui',
    attemptType,
    questionVersion: typeof value.questionVersion === 'string' ? value.questionVersion : null,
    score: typeof value.score === 'number' && Number.isFinite(value.score) ? value.score : null,
    maxScore: typeof value.maxScore === 'number' && Number.isFinite(value.maxScore) ? value.maxScore : null,
    percent: typeof value.percent === 'number' && Number.isFinite(value.percent) ? value.percent : null,
    answers: normalizeAnswers(value.answers),
    elapsedSeconds: typeof value.elapsedSeconds === 'number' && Number.isFinite(value.elapsedSeconds)
      ? value.elapsedSeconds
      : null,
    status: value.status === 'in_progress' || value.status === 'submitted' ? value.status : null,
    submittedAt: typeof value.submittedAt === 'string' ? value.submittedAt : null,
    serverReceivedAt: normalizeServerTime(value.serverReceivedAt),
  };
}

function getLocalQuizAttempts(): TeacherQuizAttempt[] {
  if (typeof window === 'undefined') return [];
  const stored = readJsonStorage<Record<string, unknown>[]>(QUIZ_ATTEMPTS_STORAGE_KEY, []).value;
  if (!Array.isArray(stored)) return [];
  return stored.map((item, idx) => {
    const id = typeof item.id === 'string' ? item.id : `local-attempt-${idx}`;
    return normalizeAttempt(id, item);
  });
}

function saveLocalQuizAttempt(attempt: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  const current = readJsonStorage<Record<string, unknown>[]>(QUIZ_ATTEMPTS_STORAGE_KEY, []).value || [];
  const filtered = Array.isArray(current) ? current.filter((a) => a.id !== attempt.id) : [];
  filtered.unshift(attempt);
  writeJsonStorage(QUIZ_ATTEMPTS_STORAGE_KEY, filtered.slice(0, 300));
}

export function subscribeAcceptedAttempts(
  onChange: (feed: AttemptFeed) => void,
  institutionId?: string,
): () => void {
  const localAttempts = getLocalQuizAttempts().filter(
    (att) => !institutionId || !att.institutionId || att.institutionId === institutionId || att.institutionId === DEFAULT_INSTITUTION_ID
  );

  if (localAttempts.length > 0) {
    onChange({
      status: 'ready',
      attempts: localAttempts,
      updatedAt: new Date(),
    });
  } else {
    onChange({ status: 'loading', attempts: [], updatedAt: null });
  }

  if (!db) {
    if (localAttempts.length === 0) {
      onChange({
        status: 'error',
        attempts: [],
        updatedAt: null,
        error: 'Firestore belum dikonfigurasi.',
      });
    }
    return () => { };
  }

  const attemptsQuery = query(
    collection(db, 'quiz_attempts'),
    where('institutionId', '==', institutionId || DEFAULT_INSTITUTION_ID),
    limit(300),
  );

  const unsubFirestore = onSnapshot(
    attemptsQuery,
    (snapshot) => {
      const remoteMap = new Map<string, TeacherQuizAttempt>();
      getLocalQuizAttempts().forEach((att) => remoteMap.set(att.id, att));
      snapshot.docs.forEach((document) => {
        const att = normalizeAttempt(document.id, document.data());
        remoteMap.set(att.id, att);
      });

      const attempts = Array.from(remoteMap.values())
        .filter((att) => !institutionId || !att.institutionId || att.institutionId === institutionId || att.institutionId === DEFAULT_INSTITUTION_ID)
        .sort(
          (left, right) =>
            (right.serverReceivedAt?.getTime() ?? (right.submittedAt ? Date.parse(right.submittedAt) : 0)) -
            (left.serverReceivedAt?.getTime() ?? (left.submittedAt ? Date.parse(left.submittedAt) : 0)),
        );

      onChange({
        status: attempts.length > 0 ? 'ready' : 'empty',
        attempts,
        updatedAt: new Date(),
      });
    },
    (error) => {
      console.error('Gagal memuat hasil kuis Panel Guru:', error);
      const cached = getLocalQuizAttempts().filter(
        (att) => !institutionId || !att.institutionId || att.institutionId === institutionId || att.institutionId === DEFAULT_INSTITUTION_ID
      );
      if (cached.length > 0) {
        onChange({
          status: 'ready',
          attempts: cached,
          updatedAt: new Date(),
        });
      } else {
        onChange({
          status: 'error',
          attempts: [],
          updatedAt: null,
          error: 'Hasil kuis gagal dimuat. Periksa koneksi dan aturan akses Firestore.',
        });
      }
    }
  );

  const handleStorageUpdate = (event: Event) => {
    const customEvt = event as CustomEvent<{ type?: string }>;
    if (!customEvt.detail || customEvt.detail.type === 'quiz' || customEvt.detail.type === 'activity') {
      const remoteMap = new Map<string, TeacherQuizAttempt>();
      getLocalQuizAttempts().forEach((att) => remoteMap.set(att.id, att));
      const attempts = Array.from(remoteMap.values())
        .filter((att) => !institutionId || !att.institutionId || att.institutionId === institutionId || att.institutionId === DEFAULT_INSTITUTION_ID)
        .sort(
          (left, right) =>
            (right.serverReceivedAt?.getTime() ?? (right.submittedAt ? Date.parse(right.submittedAt) : 0)) -
            (left.serverReceivedAt?.getTime() ?? (left.submittedAt ? Date.parse(left.submittedAt) : 0)),
        );

      if (attempts.length > 0) {
        onChange({
          status: 'ready',
          attempts,
          updatedAt: new Date(),
        });
      }
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('classroom-storage-update', handleStorageUpdate);
  }

  return () => {
    unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('classroom-storage-update', handleStorageUpdate);
    }
  };
}

export async function saveTopicQuizAttempt({
  moduleId,
  activityName,
  answers,
  score,
  maxScore,
  percent,
  attemptId,
  elapsedSeconds,
  studentIdentity,
}: {
  moduleId: TopicId;
  activityName: string;
  answers: Record<string, string>;
  score: number;
  maxScore: number;
  percent: number;
  attemptId: string;
  elapsedSeconds: number;
  studentIdentity: {
    uid: string | null;
    name: string;
    className: string;
    email?: string;
    institutionId?: string;
  };
}): Promise<void> {
  const user = auth?.currentUser;
  const effectiveUid = user?.uid || studentIdentity.uid || 'anonymous-student';
  const institutionId = studentIdentity.institutionId || DEFAULT_INSTITUTION_ID;
  const userEmail = user?.email || studentIdentity.email || '';
  const alias = studentIdentity.name || user?.displayName || (user ? `Siswa-${user.uid.slice(0, 6)}` : 'Siswa ATOMIKA');
  const className = studentIdentity.className || 'Belum diatur';
  const submittedAt = new Date().toISOString();

  const attemptData: Record<string, unknown> = {
    id: attemptId,
    uid: effectiveUid,
    email: userEmail,
    institutionId,
    alias,
    className,
    quizTitle: activityName,
    elapsedSeconds,
    status: 'submitted',
    moduleId,
    activityName,
    attemptType: 'practice',
    questionVersion: 'v1',
    answers,
    score,
    maxScore,
    percent,
    submittedAt,
  };

  // 1. Simpan ke cache lokal untuk respon instan
  saveLocalQuizAttempt(attemptData);

  // 2. Catat aktivitas murid ke profil & feed aktivitas guru
  try {
    await saveStudentActivity({
      uid: effectiveUid,
      name: alias,
      email: userEmail,
      className,
      institutionId,
      activity: `Kuis ${moduleId.toUpperCase()} · Nilai ${percent}%`,
      path: `/kuis/${moduleId}`,
      progressSummary: `Kuis ${moduleId.toUpperCase()} diselesaikan (${score}/${maxScore})`,
      progressPercent: percent,
      lastSeen: submittedAt,
    });
  } catch (err) {
    console.warn('Gagal mencatat aktivitas kuis siswa:', err);
  }

  // 3. Notifikasi event update untuk tampilan browser yang aktif
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('classroom-storage-update', {
          detail: { type: 'quiz', uid: effectiveUid, attemptId },
        })
      );
    } catch {
      // Abaikan jika custom event gagal di lingkungan non-browser
    }
  }

  // 4. Simpan ke Firestore
  if (db && isFirebaseConfigured) {
    const attemptRef = doc(db, 'quiz_attempts', attemptId);
    await setDoc(
      attemptRef,
      {
        ...attemptData,
        serverReceivedAt: serverTimestamp(),
      },
      { merge: true },
    );
  }
}
