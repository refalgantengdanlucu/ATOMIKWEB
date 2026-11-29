import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from './firebase';
import { DEFAULT_INSTITUTION_ID, isValidInstitutionId } from './access-context';
import { readJsonStorage, writeJsonStorage } from './safe-storage';
import { saveStudentActivity } from './firebase-db';
import type { TopicId } from '../types';

export type EssaySubmission = {
  id: string;
  uid: string;
  email?: string | null;
  institutionId: string;
  studentName: string;
  className: string;
  questionId: string;
  questionNumber: number;
  subtopicId: TopicId;
  subtopicTitle: string;
  prompt: string;
  answer: string;
  savedAt: string;
  updatedAt: string;
  teacherScore?: number | null;
  teacherFeedback?: string | null;
  serverReceivedAt?: Date | null;
};

function essayStorageKey(uid: string): string {
  return `atomika-essay-answers-v1:${uid}`;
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

function scanLocalEssaySubmissions(institutionId?: string): EssaySubmission[] {
  if (typeof window === 'undefined') return [];
  const list: EssaySubmission[] = [];
  const targetInstId = institutionId || DEFAULT_INSTITUTION_ID;

  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith('atomika-essay-answers-v1:')) {
        const result = readJsonStorage<Record<string, EssaySubmission>>(key, {}).value;
        if (result && typeof result === 'object') {
          Object.values(result).forEach((item) => {
            if (
              item &&
              item.id &&
              (!institutionId || !item.institutionId || item.institutionId === targetInstId || item.institutionId === DEFAULT_INSTITUTION_ID)
            ) {
              list.push(item);
            }
          });
        }
      }
    }
  } catch (e) {
    console.warn('Gagal membaca cache lokal essay:', e);
  }

  return list;
}

/**
 * Menyimpan atau memperbarui jawaban essay siswa ke Firestore dan localStorage.
 */
export async function saveEssayAnswer({
  uid,
  studentName,
  className,
  email,
  questionId,
  questionNumber,
  subtopicId,
  subtopicTitle,
  prompt,
  answer,
  institutionId,
}: {
  uid: string;
  studentName: string;
  className: string;
  email?: string | null;
  questionId: string;
  questionNumber: number;
  subtopicId: TopicId;
  subtopicTitle: string;
  prompt: string;
  answer: string;
  institutionId?: string;
}): Promise<EssaySubmission> {
  const effectiveUid = auth?.currentUser?.uid || uid || 'anonymous';
  const effectiveEmail = auth?.currentUser?.email || email || null;
  const instId = isValidInstitutionId(institutionId) ? institutionId : DEFAULT_INSTITUTION_ID;
  const now = new Date().toISOString();
  const submissionId = `${effectiveUid}_${questionId}`;

  const submission: EssaySubmission = {
    id: submissionId,
    uid: effectiveUid,
    email: effectiveEmail,
    institutionId: instId,
    studentName: studentName.trim() || auth?.currentUser?.displayName || (effectiveUid !== 'anonymous' ? `Siswa-${effectiveUid.slice(0, 6)}` : 'Siswa ATOMIKA'),
    className: className.trim() || 'Belum diatur',
    questionId,
    questionNumber,
    subtopicId,
    subtopicTitle,
    prompt,
    answer: answer.trim(),
    savedAt: now,
    updatedAt: now,
  };

  // 1. Simpan secara lokal segera untuk persistensi instan
  const localCache = readJsonStorage<Record<string, EssaySubmission>>(essayStorageKey(effectiveUid), {}).value || {};
  localCache[questionId] = submission;
  writeJsonStorage(essayStorageKey(effectiveUid), localCache);

  // 2. Catat aktivitas murid agar langsung tercermin di dashboard guru
  try {
    await saveStudentActivity({
      uid: effectiveUid,
      name: submission.studentName,
      email: submission.email || '',
      className: submission.className,
      institutionId: instId,
      activity: `Latihan Essay · ${subtopicTitle} (Soal ${questionNumber})`,
      path: '/kuis/essay',
      progressSummary: `Menjawab essay soal ${questionNumber} (${subtopicTitle})`,
      lastSeen: now,
    });
  } catch (err) {
    console.warn('Gagal mencatat aktivitas essay siswa:', err);
  }

  // 3. Dispatch event agar UI tab di browser yang sama langsung me-refresh
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('classroom-storage-update', {
          detail: { type: 'essay', uid: effectiveUid, submissionId },
        })
      );
    } catch {
      // Abaikan di lingkungan non-browser
    }
  }

  // 4. Simpan ke Firestore jika tersedia
  if (effectiveUid !== 'anonymous' && db && isFirebaseConfigured) {
    try {
      const essayDocRef = doc(db, 'essay_submissions', submissionId);
      await setDoc(
        essayDocRef,
        {
          ...submission,
          serverReceivedAt: serverTimestamp(),
        },
        { merge: true },
      );
    } catch (err) {
      console.warn('Gagal menyimpan jawaban essay ke Firestore, tersimpan di penyimpanan lokal:', err);
    }
  }

  return submission;
}

/**
 * Membaca seluruh jawaban essay siswa dari cache lokal dan Firestore.
 */
export async function loadStudentEssayAnswers(uid: string): Promise<Record<string, EssaySubmission>> {
  const localCache = readJsonStorage<Record<string, EssaySubmission>>(essayStorageKey(uid), {}).value || {};

  if (!db || !isFirebaseConfigured || !uid || uid === 'anonymous') {
    return localCache;
  }

  try {
    const q = query(collection(db, 'essay_submissions'), where('uid', '==', uid));
    const snapshot = await getDocs(q);
    const remoteData: Record<string, EssaySubmission> = {};

    snapshot.forEach((docSnap) => {
      const data = docSnap.data();
      remoteData[data.questionId] = {
        id: docSnap.id,
        uid: data.uid,
        institutionId: data.institutionId || DEFAULT_INSTITUTION_ID,
        studentName: data.studentName || 'Siswa ATOMIKA',
        className: data.className || '',
        questionId: data.questionId,
        questionNumber: data.questionNumber,
        subtopicId: data.subtopicId,
        subtopicTitle: data.subtopicTitle,
        prompt: data.prompt,
        answer: data.answer || '',
        savedAt: data.savedAt || new Date().toISOString(),
        updatedAt: data.updatedAt || new Date().toISOString(),
        teacherScore: typeof data.teacherScore === 'number' ? data.teacherScore : null,
        teacherFeedback: typeof data.teacherFeedback === 'string' ? data.teacherFeedback : null,
        serverReceivedAt: normalizeServerTime(data.serverReceivedAt),
      };
    });

    const merged = { ...localCache, ...remoteData };
    writeJsonStorage(essayStorageKey(uid), merged);
    return merged;
  } catch (err) {
    console.warn('Gagal memuat jawaban essay dari Firestore, memakai cache lokal:', err);
    return localCache;
  }
}

/**
 * Realtime listener untuk dashboard guru melihat seluruh rekapan essay siswa.
 */
export function subscribeAllEssaySubmissions(
  callback: (submissions: EssaySubmission[]) => void,
  institutionId?: string,
): () => void {
  const instId = institutionId || DEFAULT_INSTITUTION_ID;

  // Berikan data awal dari cache lokal segera
  const localList = scanLocalEssaySubmissions(institutionId);
  if (localList.length > 0) {
    callback(localList.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
  }

  if (!db || !isFirebaseConfigured) {
    if (localList.length === 0) {
      callback([]);
    }
    return () => {};
  }

  let unsubFirestore: (() => void) = () => {};

  try {
    const q = query(collection(db, 'essay_submissions'));

    unsubFirestore = onSnapshot(
      q,
      (snapshot) => {
        const mergedMap = new Map<string, EssaySubmission>();
        // Masukkan lokal terlebih dahulu
        scanLocalEssaySubmissions(institutionId).forEach((s) => mergedMap.set(s.id, s));

        // Gabungkan dan perbarui dengan data Firestore
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          if (!institutionId || !data.institutionId || data.institutionId === instId || data.institutionId === DEFAULT_INSTITUTION_ID) {
            mergedMap.set(docSnap.id, {
              id: docSnap.id,
              uid: data.uid,
              email: data.email || null,
              institutionId: data.institutionId || instId,
              studentName: data.studentName || 'Siswa ATOMIKA',
              className: data.className || '',
              questionId: data.questionId,
              questionNumber: data.questionNumber,
              subtopicId: data.subtopicId,
              subtopicTitle: data.subtopicTitle,
              prompt: data.prompt,
              answer: data.answer || '',
              savedAt: data.savedAt || new Date().toISOString(),
              updatedAt: data.updatedAt || new Date().toISOString(),
              teacherScore: typeof data.teacherScore === 'number' ? data.teacherScore : null,
              teacherFeedback: typeof data.teacherFeedback === 'string' ? data.teacherFeedback : null,
              serverReceivedAt: normalizeServerTime(data.serverReceivedAt),
            });
          }
        });

        // Urutkan berdasarkan waktu pembaruan terbaru
        const items = Array.from(mergedMap.values()).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        callback(items);
      },
      (error) => {
        console.error('Gagal mengambil data essay dari Firestore:', error);
        const cached = scanLocalEssaySubmissions(institutionId).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
        callback(cached);
      },
    );
  } catch (err) {
    console.error('Error saat subscribe essay submissions:', err);
    callback(scanLocalEssaySubmissions(institutionId));
  }

  const handleStorageUpdate = (event: Event) => {
    const customEvt = event as CustomEvent<{ type?: string }>;
    if (!customEvt.detail || customEvt.detail.type?.startsWith('essay')) {
      const items = scanLocalEssaySubmissions(institutionId).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      if (items.length > 0) {
        callback(items);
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

/**
 * Memperbarui nilai dan umpan balik guru untuk jawaban essay siswa.
 */
export async function gradeEssaySubmission(
  submissionIdOrParams: string | { submissionId: string; score: number | null; feedback: string },
  teacherScore?: number | null,
  teacherFeedback?: string,
): Promise<void> {
  let subId = '';
  let scoreVal: number | null = null;
  let feedbackVal = '';

  if (typeof submissionIdOrParams === 'object' && submissionIdOrParams !== null) {
    subId = submissionIdOrParams.submissionId;
    scoreVal = submissionIdOrParams.score;
    feedbackVal = submissionIdOrParams.feedback || '';
  } else {
    subId = submissionIdOrParams;
    scoreVal = teacherScore !== undefined ? teacherScore : null;
    feedbackVal = teacherFeedback || '';
  }

  // Perbarui cache lokal jika ada
  if (typeof window !== 'undefined') {
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith('atomika-essay-answers-v1:')) {
          const result = readJsonStorage<Record<string, EssaySubmission>>(key, {}).value;
          if (result && typeof result === 'object') {
            for (const item of Object.values(result)) {
              if (item.id === subId) {
                item.teacherScore = scoreVal;
                item.teacherFeedback = feedbackVal;
                writeJsonStorage(key, result);
                break;
              }
            }
          }
        }
      }
      window.dispatchEvent(
        new CustomEvent('classroom-storage-update', {
          detail: { type: 'essay-grade', submissionId: subId, score: scoreVal },
        })
      );
    } catch (e) {
      console.warn('Gagal memperbarui nilai essay di cache lokal:', e);
    }
  }

  if (db && isFirebaseConfigured) {
    const essayDocRef = doc(db, 'essay_submissions', subId);
    await setDoc(
      essayDocRef,
      {
        teacherScore: scoreVal,
        teacherFeedback: feedbackVal.trim(),
        gradedAt: new Date().toISOString(),
      },
      { merge: true },
    );
  }
}
