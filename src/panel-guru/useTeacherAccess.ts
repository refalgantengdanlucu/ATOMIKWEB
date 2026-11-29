import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { isValidInstitutionId } from '../lib/access-context';
import { isTeacherEmail } from '../lib/teacher-auth';
import { auth, db } from '../lib/firebase';

export type TeacherAccessStatus = 'checking' | 'allowed' | 'denied';

export function useTeacherAccess() {
  const [status, setStatus] = useState<TeacherAccessStatus>(auth && db ? 'checking' : 'denied');

  useEffect(() => {
    const firebaseAuth = auth;
    const firestore = db;
    if (!firebaseAuth || !firestore) {
      return;
    }

    let active = true;
    let revision = 0;
    const unsubscribe = onAuthStateChanged(firebaseAuth, async (user) => {
      const currentRevision = ++revision;
      if (!user) {
        setStatus('denied');
        return;
      }

      // Email wildatuzzahrah@gmail.com adalah satu-satunya email yang diizinkan mengakses Panel Guru
      if (!isTeacherEmail(user.email)) {
        setStatus('denied');
        return;
      }

      setStatus('checking');
      try {
        const [token, teacherDocument] = await Promise.all([
          user.getIdTokenResult().catch(() => null),
          getDoc(doc(firestore, 'teachers', user.uid)).catch(() => null),
        ]);

        if (!active || currentRevision !== revision) return;

        const hasCustomClaim = token?.claims?.role === 'teacher';
        const hasTeacherDoc = Boolean(
          teacherDocument?.exists() && isValidInstitutionId(teacherDocument.data()?.institutionId)
        );
        const isVerifiedTeacher =
          Boolean(user.emailVerified) || user.providerData.some((p) => p.providerId === 'google.com');

        if (hasCustomClaim || hasTeacherDoc || isVerifiedTeacher) {
          setStatus('allowed');
        } else {
          setStatus('denied');
        }
      } catch (error: unknown) {
        if (!active || currentRevision !== revision) return;
        console.error('Gagal memverifikasi keanggotaan Panel Guru:', error);
        if (
          isTeacherEmail(user.email) &&
          (Boolean(user.emailVerified) || user.providerData.some((p) => p.providerId === 'google.com'))
        ) {
          setStatus('allowed');
        } else {
          setStatus('denied');
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return status;
}
