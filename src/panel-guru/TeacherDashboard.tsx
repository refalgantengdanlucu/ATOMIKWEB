import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  FileText,
  GraduationCap,
  Mail,
  Search,
  Sparkles,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { getQuestionsForAttempt } from './questionBank';
import {
  subscribeAcceptedAttempts,
  type AttemptFeed,
  type TeacherQuizAttempt,
} from './quizAttempts';
import {
  getJakartaDateParts,
  parseAttendanceDate,
  subscribeAllAttendances,
  subscribeStudentActivities,
  subscribeStudentProfiles,
  type GlobalAttendanceRecord,
  type StudentProfileRecord,
} from '../lib/firebase-db';
import {
  gradeEssaySubmission,
  subscribeAllEssaySubmissions,
  type EssaySubmission,
} from '../lib/essay-db';
import type { StudentActivity } from '../lib/classroom';
import { TOPICS } from '../data/topics';
import { SECTIONS } from '../data/sections';
import { QUIZ_QUESTIONS } from '../data/quizQuestions';
import { ESSAY_QUESTIONS } from '../data/essayQuestions';
import { TeacherCurriculumQuizRecap } from '../components/classroom/TeacherCurriculumQuizRecap';
import { TeacherEssayRecap } from '../components/classroom/TeacherEssayRecap';
import { TeacherAttendanceRecap } from '../components/classroom/TeacherAttendanceRecap';
import { SkeletonBlock } from '../components/Skeleton';

const EMPTY_FEED: AttemptFeed = {
  status: 'loading',
  attempts: [],
  updatedAt: null,
};

const jakartaDateFormatter = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'full',
  timeZone: 'Asia/Jakarta',
});

function formatServerTime(date: Date | null) {
  if (!date) return 'Waktu server tidak direkam';
  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function formatRelativeTime(dateString?: string | null): string {
  if (!dateString) return 'Belum ada aktivitas';
  const timestamp = Date.parse(dateString);
  if (Number.isNaN(timestamp)) return dateString;

  const diffMs = Date.now() - timestamp;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHours = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (diffSec < 60) return 'Baru saja';
  if (diffMin < 60) return `${diffMin} menit yang lalu`;
  if (diffHours < 24) return `${diffHours} jam yang lalu`;
  if (diffDays === 1) return 'Kemarin';
  if (diffDays < 7) return `${diffDays} hari yang lalu`;

  return new Intl.DateTimeFormat('id-ID', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp));
}

function attemptTypeLabel(type: TeacherQuizAttempt['attemptType']) {
  if (type === 'diagnostic') return 'Diagnostik';
  if (type === 'practice') return 'Latihan';
  return 'Tidak diketahui';
}

function moduleLabel(moduleId: string | null) {
  if (moduleId === 't1') return 'Kuis 1: Struktur Atom';
  if (moduleId === 't2') return 'Kuis 2: Nomor Atom & Massa';
  if (moduleId === 't3') return 'Kuis 3: Ion & Elektron';
  return moduleId ? moduleId.toUpperCase() : 'Modul tidak tercatat';
}

interface StudentAggregate {
  uid: string;
  name: string;
  email: string;
  className: string;
  lastSeen: string;
  lastActivity: string;
  lastPath: string;
  progressSummary: string;
  progressPercent: number;
  visitedSectionIds: string[];
  isActive: boolean;
  todayAttendance?: GlobalAttendanceRecord;
  attendances: GlobalAttendanceRecord[];
  quizzes: {
    t1?: TeacherQuizAttempt;
    t2?: TeacherQuizAttempt;
    t3?: TeacherQuizAttempt;
    all: TeacherQuizAttempt[];
  };
  quizzesCompletedCount: number;
  averageQuizScore: number | null;
  essaySubmissions: Record<string, EssaySubmission>;
  essayAnsweredCount: number;
}

export function TeacherDashboard({ institutionId }: { institutionId: string }) {
  const [nowTime] = useState(() => Date.now());
  const [activeTab, setActiveTab] = useState<'roster' | 'attendance_recap' | 'quiz_recap' | 'essay_recap' | 'attempts'>('roster');

  // Stream data realtime dari Firestore & local cache
  const [feed, setFeed] = useState<AttemptFeed>(EMPTY_FEED);
  const [profiles, setProfiles] = useState<StudentProfileRecord[]>([]);
  const [activities, setActivities] = useState<StudentActivity[]>([]);
  const [essaySubmissions, setEssaySubmissions] = useState<EssaySubmission[]>([]);
  const [attendances, setAttendances] = useState<GlobalAttendanceRecord[]>([]);

  // Filter & Search di Daftar Murid
  const [searchQuery, setSearchQuery] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive' | 'completed' | 'incomplete'>('all');

  // Detail Modal Murid
  const [selectedStudentUid, setSelectedStudentUid] = useState<string | null>(null);

  // Filter Percobaan Kuis
  const [moduleFilter, setModuleFilter] = useState('all');
  const [activityFilter, setActivityFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [versionFilter, setVersionFilter] = useState('all');
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);

  useEffect(() => {
    const unsubAttempts = subscribeAcceptedAttempts(setFeed, institutionId);
    const unsubProfiles = subscribeStudentProfiles(setProfiles);
    const unsubActivities = subscribeStudentActivities(setActivities, institutionId);
    const unsubEssays = subscribeAllEssaySubmissions(setEssaySubmissions, institutionId);
    const unsubAttendance = subscribeAllAttendances(setAttendances, institutionId);

    return () => {
      unsubAttempts();
      unsubProfiles();
      unsubActivities();
      unsubEssays();
      unsubAttendance();
    };
  }, [institutionId]);

  // Agregasi seluruh data murid berdasarkan UID
  const studentRoster = useMemo<StudentAggregate[]>(() => {
    const map = new Map<string, StudentAggregate>();

    // 1. Siswa dari profiles
    profiles.forEach((p) => {
      map.set(p.uid, {
        uid: p.uid,
        name: p.name || 'Siswa ATOMIKA',
        email: p.email || '',
        className: p.className || 'Belum diatur',
        lastSeen: p.lastSeen || p.updatedAt || '',
        lastActivity: 'Mendaftar ke ATOMIKA',
        lastPath: '/',
        progressSummary: '',
        progressPercent: p.progressPercent ?? 0,
        visitedSectionIds: [],
        isActive: false,
        attendances: [],
        quizzes: { all: [] },
        quizzesCompletedCount: 0,
        averageQuizScore: null,
        essaySubmissions: {},
        essayAnsweredCount: 0,
      });
    });

    // 2. Gabungkan data aktivitas
    activities.forEach((act) => {
      const key = act.uid || `alias:${act.name}|${act.className}`;
      let student = map.get(key);
      if (!student) {
        student = {
          uid: act.uid || key,
          name: act.name || 'Siswa ATOMIKA',
          email: act.email || '',
          className: act.className || 'Belum diatur',
          lastSeen: act.lastSeen || '',
          lastActivity: act.activity || 'Sedang belajar',
          lastPath: act.path || '/',
          progressSummary: act.progressSummary || '',
          progressPercent: act.progressPercent ?? 0,
          visitedSectionIds: act.visitedSectionIds || [],
          isActive: false,
          attendances: [],
          quizzes: { all: [] },
          quizzesCompletedCount: 0,
          averageQuizScore: null,
          essaySubmissions: {},
          essayAnsweredCount: 0,
        };
        map.set(key, student);
      } else {
        if (!student.email && act.email) student.email = act.email;
        if ((!student.className || student.className === 'Belum diatur') && act.className) student.className = act.className;
        if (act.activity) student.lastActivity = act.activity;
        if (act.path) student.lastPath = act.path;
        if (act.progressSummary) student.progressSummary = act.progressSummary;
        if (act.visitedSectionIds && act.visitedSectionIds.length > student.visitedSectionIds.length) {
          student.visitedSectionIds = act.visitedSectionIds;
        }
        if (typeof act.progressPercent === 'number' && act.progressPercent > student.progressPercent) {
          student.progressPercent = act.progressPercent;
        }
        if (Date.parse(act.lastSeen) > (Date.parse(student.lastSeen) || 0)) {
          student.lastSeen = act.lastSeen;
        }
      }
    });

    // 3. Gabungkan hasil kuis
    feed.attempts.forEach((att) => {
      const key = att.uid || `alias:${att.alias}|${att.className || ''}`;
      let student = map.get(key);
      if (!student) {
        student = {
          uid: att.uid || key,
          name: att.alias || 'Siswa ATOMIKA',
          email: att.email || '',
          className: att.className || 'Belum diatur',
          lastSeen: att.submittedAt || att.serverReceivedAt?.toISOString() || '',
          lastActivity: att.activityName || 'Mengerjakan Kuis',
          lastPath: `/kuis/${att.moduleId || ''}`,
          progressSummary: '',
          progressPercent: 0,
          visitedSectionIds: [],
          isActive: false,
          attendances: [],
          quizzes: { all: [] },
          quizzesCompletedCount: 0,
          averageQuizScore: null,
          essaySubmissions: {},
          essayAnsweredCount: 0,
        };
        map.set(key, student);
      } else {
        if (!student.email && att.email) student.email = att.email;
        if ((!student.className || student.className === 'Belum diatur') && att.className) student.className = att.className;
        const attTime = att.submittedAt || att.serverReceivedAt?.toISOString() || '';
        if (Date.parse(attTime) > (Date.parse(student.lastSeen) || 0)) {
          student.lastSeen = attTime;
          student.lastActivity = att.activityName || 'Selesai Kuis';
        }
      }

      student.quizzes.all.push(att);
      const mod = att.moduleId;
      if (mod === 't1' || mod === 't2' || mod === 't3') {
        const existing = student.quizzes[mod];
        if (!existing || (att.percent ?? 0) >= (existing.percent ?? 0)) {
          student.quizzes[mod] = att;
        }
      }
    });

    // 4. Gabungkan jawaban essay
    essaySubmissions.forEach((sub) => {
      const key = sub.uid || `alias:${sub.studentName}|${sub.className || ''}`;
      let student = map.get(key);
      if (!student) {
        student = {
          uid: sub.uid || key,
          name: sub.studentName || 'Siswa ATOMIKA',
          email: sub.email || '',
          className: sub.className || 'Belum diatur',
          lastSeen: sub.updatedAt || sub.savedAt || '',
          lastActivity: `Menyimpan Essay (${sub.subtopicTitle})`,
          lastPath: '/kuis/essay',
          progressSummary: '',
          progressPercent: 0,
          visitedSectionIds: [],
          isActive: false,
          attendances: [],
          quizzes: { all: [] },
          quizzesCompletedCount: 0,
          averageQuizScore: null,
          essaySubmissions: {},
          essayAnsweredCount: 0,
        };
        map.set(key, student);
      } else {
        if (!student.email && sub.email) student.email = sub.email;
        if ((!student.className || student.className === 'Belum diatur') && sub.className) student.className = sub.className;
        if (Date.parse(sub.updatedAt) > (Date.parse(student.lastSeen) || 0)) {
          student.lastSeen = sub.updatedAt;
          student.lastActivity = `Menjawab Essay: Soal ${sub.questionNumber}`;
        }
      }

      student.essaySubmissions[sub.questionId] = sub;
    });

    // 5. Gabungkan data presensi kehadiran
    const todayDateKey = getJakartaDateParts().dateKey;
    attendances.forEach((att) => {
      const key = att.uid;
      let existingStudent = map.get(key);
      if (!existingStudent) {
        for (const s of map.values()) {
          if (s.name.trim().toLowerCase() === att.name.trim().toLowerCase()) {
            existingStudent = s;
            break;
          }
        }
      }

      let checkInIso = '';
      try {
        const parsed = parseAttendanceDate(att.attendedAt || att.checkedInAt);
        checkInIso = parsed.toISOString();
      } catch {
        checkInIso = '';
      }

      const targetStudent: StudentAggregate = existingStudent || {
        uid: att.uid,
        name: att.name || 'Siswa ATOMIKA',
        email: att.email || '',
        className: att.className || 'Belum diatur',
        lastSeen: checkInIso,
        lastActivity: 'Presensi · Hadir',
        lastPath: '/presensi',
        progressSummary: '',
        progressPercent: 0,
        visitedSectionIds: [],
        isActive: false,
        attendances: [],
        quizzes: { all: [] },
        quizzesCompletedCount: 0,
        averageQuizScore: null,
        essaySubmissions: {},
        essayAnsweredCount: 0,
      };

      if (!existingStudent) {
        map.set(key, targetStudent);
      }

      targetStudent.attendances.push(att);
      if (att.dateKey === todayDateKey && !targetStudent.todayAttendance) {
        targetStudent.todayAttendance = att;
      }
      if (!targetStudent.lastActivity || targetStudent.lastActivity === 'Mendaftar ke ATOMIKA') {
        targetStudent.lastActivity = 'Presensi · Hadir';
      }
      if (checkInIso && Date.parse(checkInIso) > (Date.parse(targetStudent.lastSeen) || 0)) {
        targetStudent.lastSeen = checkInIso;
      }
    });

    // Hitung ringkasan per siswa
    const totalSectionsCount = TOPICS.reduce((acc, t) => acc + t.sectionIds.length, 0);

    return Array.from(map.values()).map((student) => {
      // Hitung persentase materi
      let pct = student.progressPercent;
      if (student.visitedSectionIds.length > 0 && totalSectionsCount > 0) {
        pct = Math.max(pct, Math.round((student.visitedSectionIds.length / totalSectionsCount) * 100));
      }

      // Kuis yang selesai
      const completedModules = ['t1', 't2', 't3'].filter((mod) => student.quizzes[mod as 't1' | 't2' | 't3'] !== undefined);
      const quizzesCompletedCount = completedModules.length;

      // Rata-rata nilai kuis
      const scores = completedModules
        .map((mod) => student.quizzes[mod as 't1' | 't2' | 't3']?.percent)
        .filter((val): val is number => typeof val === 'number');
      const averageQuizScore = scores.length > 0 ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;

      // Essay dijawab
      const essayAnsweredCount = Object.values(student.essaySubmissions).filter((s) => Boolean(s.answer.trim())).length;

      // Aktif dalam 7 hari terakhir
      const lastSeenMs = Date.parse(student.lastSeen);
      const isActive = !Number.isNaN(lastSeenMs) && nowTime - lastSeenMs <= 7 * 24 * 60 * 60 * 1000;

      return {
        ...student,
        progressPercent: pct,
        quizzesCompletedCount,
        averageQuizScore,
        essayAnsweredCount,
        isActive,
      };
    }).sort((a, b) => (Date.parse(b.lastSeen) || 0) - (Date.parse(a.lastSeen) || 0));
  }, [profiles, activities, feed.attempts, essaySubmissions, attendances, nowTime]);

  // Statistik Ringkasan Aktivitas (Section 3.A)
  const metrics = useMemo(() => {
    const total = studentRoster.length;
    const active = studentRoster.filter((s) => s.isActive).length;
    const completed = studentRoster.filter((s) => s.progressPercent >= 100 && s.quizzesCompletedCount >= 3).length;
    const incomplete = total - completed;
    const attendedToday = studentRoster.filter((s) => Boolean(s.todayAttendance)).length;

    const quizScores = studentRoster
      .map((s) => s.averageQuizScore)
      .filter((s): s is number => typeof s === 'number');
    const avgQuiz = quizScores.length > 0 ? Math.round(quizScores.reduce((a, b) => a + b, 0) / quizScores.length) : 0;

    const progressScores = studentRoster.map((s) => s.progressPercent);
    const avgProgress = progressScores.length > 0 ? Math.round(progressScores.reduce((a, b) => a + b, 0) / progressScores.length) : 0;

    const totalEssayAnswers = studentRoster.reduce((acc, s) => acc + s.essayAnsweredCount, 0);

    return {
      total,
      active,
      incomplete,
      completed,
      avgQuiz,
      avgProgress,
      totalEssayAnswers,
      attendedToday,
    };
  }, [studentRoster]);

  // Daftar kelas unik untuk dropdown filter
  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    studentRoster.forEach((s) => {
      if (s.className && s.className !== 'Belum diatur') set.add(s.className);
    });
    return Array.from(set).sort();
  }, [studentRoster]);

  // Filter daftar murid
  const filteredStudents = useMemo(() => {
    return studentRoster.filter((student) => {
      // Query filter
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        student.name.toLowerCase().includes(q) ||
        student.email.toLowerCase().includes(q) ||
        student.uid.toLowerCase().includes(q) ||
        student.className.toLowerCase().includes(q);

      // Class filter
      const matchesClass = classFilter === 'all' || student.className === classFilter;

      // Status filter
      let matchesStatus = true;
      if (statusFilter === 'active') matchesStatus = student.isActive;
      else if (statusFilter === 'inactive') matchesStatus = !student.isActive;
      else if (statusFilter === 'completed') matchesStatus = student.progressPercent >= 100 && student.quizzesCompletedCount >= 3;
      else if (statusFilter === 'incomplete') matchesStatus = !(student.progressPercent >= 100 && student.quizzesCompletedCount >= 3);

      return matchesSearch && matchesClass && matchesStatus;
    });
  }, [studentRoster, searchQuery, classFilter, statusFilter]);

  // Murid yang sedang dilihat detailnya
  const selectedStudent = useMemo(() => {
    if (!selectedStudentUid) return null;
    return studentRoster.find((s) => s.uid === selectedStudentUid) ?? null;
  }, [studentRoster, selectedStudentUid]);

  // Filter Raw Attempts Feed (Tab 4)
  const filteredAttempts = useMemo(
    () => feed.attempts.filter((attempt) =>
      (moduleFilter === 'all' || attempt.moduleId === moduleFilter) &&
      (activityFilter === 'all' || attempt.activityName === activityFilter) &&
      (typeFilter === 'all' || attempt.attemptType === typeFilter) &&
      (versionFilter === 'all' || attempt.questionVersion === versionFilter)
    ),
    [feed.attempts, moduleFilter, activityFilter, typeFilter, versionFilter]
  );
  const selectedAttempt = filteredAttempts.find((attempt) => attempt.id === selectedAttemptId) ?? null;

  const modules = [...new Set(feed.attempts.map((attempt) => attempt.moduleId).filter((value): value is string => Boolean(value)))].sort();
  const activitiesList = [...new Set(feed.attempts.map((attempt) => attempt.activityName))].sort();
  const types = [...new Set(feed.attempts.map((attempt) => attempt.attemptType))].sort();
  const versions = [...new Set(feed.attempts.map((attempt) => attempt.questionVersion).filter((value): value is string => Boolean(value)))].sort();

  return (
    <main className="mx-auto min-w-0 max-w-7xl space-y-6 px-4 py-8 sm:px-6">
      {/* Header Utama */}
      <header className="rounded-3xl border border-[#F1E5D8] bg-white p-6 shadow-xs sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-[#FFEDD5] px-3 py-1 text-xs font-bold text-[#9A3412]">
              <GraduationCap className="h-4 w-4 text-[#F97316]" aria-hidden="true" />
              <span>Portal Otoritas Guru ATOMIKA</span>
            </div>
            <h1 className="mt-2 text-2xl font-black tracking-tight text-[#172033] sm:text-3xl">
              Dashboard Guru & Rekap Aktivitas
            </h1>
            <p className="mt-1 text-sm text-[#475569]">
              Pantau progres belajar, hasil pengerjaan Kuis 1–3, serta jawaban latihan essay seluruh murid secara realtime dari database Firebase.
            </p>
          </div>
          <Link
            to="/"
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 py-2.5 text-sm font-semibold text-[#172033] shadow-2xs hover:bg-slate-50 transition-colors"
          >
            <ArrowLeft className="h-4 w-4 text-[#C2410C]" /> Beranda Website
          </Link>
        </div>

        {/* Tab Navigasi Utama Dashboard Guru */}
        <div className="mt-6 flex gap-2 overflow-x-auto border-b border-[#F1E5D8] pb-1 pt-2">
          <button
            type="button"
            onClick={() => setActiveTab('roster')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition-all sm:text-sm ${
              activeTab === 'roster'
                ? 'border-b-2 border-[#C2410C] bg-orange-50 text-[#C2410C]'
                : 'text-[#475569] hover:bg-orange-50/50 hover:text-[#172033]'
            }`}
          >
            <Users className="h-4 w-4" />
            <span>Aktivitas & Daftar Murid</span>
            <span className="rounded-full bg-orange-200/70 px-2 py-0.5 text-xs font-black text-[#9A3412]">
              {metrics.total}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('attendance_recap')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition-all sm:text-sm ${
              activeTab === 'attendance_recap'
                ? 'border-b-2 border-[#C2410C] bg-orange-50 text-[#C2410C]'
                : 'text-[#475569] hover:bg-orange-50/50 hover:text-[#172033]'
            }`}
          >
            <CalendarCheck className="h-4 w-4" />
            <span>Rekap Presensi</span>
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
              {metrics.attendedToday} Hadir
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('quiz_recap')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition-all sm:text-sm ${
              activeTab === 'quiz_recap'
                ? 'border-b-2 border-[#C2410C] bg-orange-50 text-[#C2410C]'
                : 'text-[#475569] hover:bg-orange-50/50 hover:text-[#172033]'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            <span>Rekap Kuis 1, 2, 3</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('essay_recap')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition-all sm:text-sm ${
              activeTab === 'essay_recap'
                ? 'border-b-2 border-[#C2410C] bg-orange-50 text-[#C2410C]'
                : 'text-[#475569] hover:bg-orange-50/50 hover:text-[#172033]'
            }`}
          >
            <FileText className="h-4 w-4" />
            <span>Latihan Soal Essay</span>
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-700">
              {metrics.totalEssayAnswers}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('attempts')}
            className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition-all sm:text-sm ${
              activeTab === 'attempts'
                ? 'border-b-2 border-[#C2410C] bg-orange-50 text-[#C2410C]'
                : 'text-[#475569] hover:bg-orange-50/50 hover:text-[#172033]'
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            <span>Riwayat Percobaan Kuis</span>
          </button>
        </div>
      </header>

      {/* ======================================================== */}
      {/* TAB 1: AKTIVITAS & DAFTAR MURID (Section 3.A, 3.B, 3.C)   */}
      {/* ======================================================== */}
      {activeTab === 'roster' && (
        <div className="space-y-6">
          {/* 3.A. RINGKASAN AKTIVITAS (6 KARTU METRIK) */}
          <section aria-labelledby="activity-summary-title">
            <h2 id="activity-summary-title" className="sr-only">Ringkasan Aktivitas Murid</h2>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              {/* Total Murid */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Total Murid</span>
                  <div className="rounded-xl bg-orange-100 p-2 text-[#C2410C]">
                    <Users className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-2 text-2xl font-black text-[#172033] sm:text-3xl">{metrics.total}</p>
                <p className="mt-1 text-xs text-[#64748B]">Akun terdaftar di database</p>
              </div>

              {/* Hadir Hari Ini */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Hadir Hari Ini</span>
                  <div className="rounded-xl bg-emerald-100 p-2 text-emerald-700">
                    <CalendarCheck className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-2 text-2xl font-black text-emerald-700 sm:text-3xl">{metrics.attendedToday}</p>
                <p className="mt-1 text-xs text-[#64748B]">Presensi murid hari ini</p>
              </div>

              {/* Murid Aktif */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Murid Aktif</span>
                  <div className="rounded-xl bg-green-100 p-2 text-green-700">
                    <UserCheck className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-2 text-2xl font-black text-green-700 sm:text-3xl">{metrics.active}</p>
                <p className="mt-1 text-xs text-[#64748B]">Aktif dalam 7 hari terakhir</p>
              </div>

              {/* Belum Selesai */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Belum Selesai</span>
                  <div className="rounded-xl bg-amber-100 p-2 text-amber-700">
                    <Clock className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-2 text-2xl font-black text-amber-700 sm:text-3xl">{metrics.incomplete}</p>
                <p className="mt-1 text-xs text-[#64748B]">Progres &lt; 100% atau kuis &lt; 3</p>
              </div>

              {/* Rata-rata Kuis */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Rata-rata Kuis</span>
                  <div className="rounded-xl bg-blue-100 p-2 text-blue-700">
                    <BookOpen className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-2 text-2xl font-black text-[#172033] sm:text-3xl">{metrics.avgQuiz}%</p>
                <p className="mt-1 text-xs text-[#64748B]">Rata-rata Kuis 1, 2, dan 3</p>
              </div>

              {/* Rata-rata Progres */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Rata-rata Progres</span>
                  <div className="rounded-xl bg-purple-100 p-2 text-purple-700">
                    <CheckCircle2 className="h-4 w-4" />
                  </div>
                </div>
                <p className="mt-2 text-2xl font-black text-[#172033] sm:text-3xl">{metrics.avgProgress}%</p>
                <p className="mt-1 text-xs text-[#64748B]">Kelengkapan materi murid</p>
              </div>
            </div>
          </section>

          {/* 3.B. DAFTAR MURID (FILTER & TABEL LENGKAP) */}
          <section className="rounded-3xl border border-[#F1E5D8] bg-white p-5 shadow-xs sm:p-8" aria-labelledby="student-list-title">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#F1E5D8] pb-5">
              <div>
                <h2 id="student-list-title" className="text-xl font-bold text-[#172033]">
                  Daftar Murid Terdaftar
                </h2>
                <p className="mt-1 text-sm text-[#475569]">
                  Menampilkan {filteredStudents.length} dari {studentRoster.length} murid terdaftar. Klik murid untuk membuka rincian lengkap.
                </p>
              </div>

              {/* Filter & Search Bar */}
              <div className="flex flex-wrap items-center gap-3">
                {/* Input Pencarian */}
                <div className="relative min-w-[220px]">
                  <Search className="absolute left-3 top-3 h-4 w-4 text-[#94A3B8]" />
                  <input
                    type="text"
                    placeholder="Cari nama atau email..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full rounded-xl border border-[#CBD5E1] bg-white py-2 pl-9 pr-3 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-2.5 top-2.5 text-xs text-[#94A3B8] hover:text-[#172033]"
                    >
                      ✕
                    </button>
                  )}
                </div>

                {/* Filter Kelas */}
                <select
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  className="rounded-xl border border-[#CBD5E1] bg-white px-3 py-2 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
                >
                  <option value="all">Semua Kelas</option>
                  {availableClasses.map((cls) => (
                    <option key={cls} value={cls}>{cls}</option>
                  ))}
                </select>

                {/* Filter Status */}
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as any)}
                  className="rounded-xl border border-[#CBD5E1] bg-white px-3 py-2 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
                >
                  <option value="all">Semua Status</option>
                  <option value="active">Aktif (7 hari)</option>
                  <option value="inactive">Belum Aktif</option>
                  <option value="completed">Selesai Belajar</option>
                  <option value="incomplete">Belum Selesai</option>
                </select>
              </div>
            </div>

            {/* Tabel Daftar Murid */}
            <div className="mt-5 overflow-x-auto">
              {filteredStudents.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#CBD5E1] p-12 text-center">
                  <Users className="mx-auto h-12 w-12 text-[#94A3B8]" />
                  <p className="mt-3 text-base font-bold text-[#172033]">
                    {searchQuery || classFilter !== 'all' || statusFilter !== 'all'
                      ? 'Tidak ada murid yang sesuai dengan filter pencarian.'
                      : 'Belum ada data murid yang tercatat di Firebase.'}
                  </p>
                  <p className="mt-1 text-sm text-[#64748B]">
                    Aktivitas murid baru yang melakukan pembelajaran akan otomatis muncul di tabel ini secara realtime.
                  </p>
                </div>
              ) : (
                <table className="w-full text-left text-sm text-[#172033]">
                  <thead className="bg-[#FFF8F0] text-xs font-bold uppercase tracking-wider text-[#64748B]">
                    <tr>
                      <th className="rounded-l-xl px-4 py-3.5">Murid</th>
                      <th className="px-4 py-3.5">Kelas</th>
                      <th className="px-4 py-3.5">Presensi Hari Ini</th>
                      <th className="px-4 py-3.5">Progres Belajar</th>
                      <th className="px-4 py-3.5">Kuis 1–3</th>
                      <th className="px-4 py-3.5">Latihan Essay</th>
                      <th className="px-4 py-3.5">Aktivitas Terakhir</th>
                      <th className="rounded-r-xl px-4 py-3.5 text-center">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1E5D8]">
                    {filteredStudents.map((student) => {
                      const q1 = student.quizzes.t1?.percent;
                      const q2 = student.quizzes.t2?.percent;
                      const q3 = student.quizzes.t3?.percent;

                      return (
                        <tr
                          key={student.uid}
                          className="hover:bg-orange-50/30 transition-colors"
                        >
                          {/* Nama & Email */}
                          <td className="px-4 py-4">
                            <div className="font-bold text-[#172033] flex items-center gap-2">
                              <span>{student.name}</span>
                              {student.isActive && (
                                <span className="inline-block h-2 w-2 rounded-full bg-green-500" title="Aktif" />
                              )}
                            </div>
                            <div className="text-xs text-[#64748B] flex items-center gap-1 mt-0.5">
                              <Mail className="h-3 w-3 text-slate-400" />
                              <span>{student.email || 'Email belum tercatat'}</span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                              UID: {student.uid.slice(0, 8)}...
                            </div>
                          </td>

                          {/* Kelas */}
                          <td className="px-4 py-4 text-xs font-semibold text-[#475569]">
                            <span className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700">
                              {student.className}
                            </span>
                          </td>

                          {/* Presensi Hari Ini */}
                          <td className="px-4 py-4">
                            {student.todayAttendance ? (
                              <div>
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                                  Hadir
                                </span>
                                <span className="text-[11px] font-semibold text-emerald-800 block mt-0.5">
                                  {(() => {
                                    try {
                                      const d = parseAttendanceDate(student.todayAttendance.attendedAt || student.todayAttendance.checkedInAt);
                                      return d.toLocaleTimeString('id-ID', {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                        timeZone: 'Asia/Jakarta',
                                      }) + ' WIB';
                                    } catch {
                                      return 'Tercatat';
                                    }
                                  })()}
                                </span>
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-500">
                                Belum Presensi
                              </span>
                            )}
                          </td>

                          {/* Progres Belajar */}
                          <td className="px-4 py-4">
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-24 rounded-full bg-[#E2E8F0] overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-[#C2410C]"
                                  style={{ width: `${student.progressPercent}%` }}
                                />
                              </div>
                              <span className="text-xs font-bold text-[#172033]">
                                {student.progressPercent}%
                              </span>
                            </div>
                            <span className="text-[11px] text-[#64748B] mt-0.5 block">
                              {student.visitedSectionIds.length} subbab dibuka
                            </span>
                          </td>

                          {/* Kuis 1–3 */}
                          <td className="px-4 py-4">
                            <div className="flex items-center gap-1.5 text-xs">
                              {/* Kuis 1 */}
                              <span
                                className={`rounded px-1.5 py-0.5 font-bold ${
                                  q1 !== undefined
                                    ? 'bg-green-100 text-green-800'
                                    : 'bg-slate-100 text-slate-400'
                                }`}
                                title={q1 !== undefined ? `Kuis 1: ${q1}%` : 'Kuis 1 Belum'}
                              >
                                K1: {q1 !== undefined ? `${q1}%` : '—'}
                              </span>

                              {/* Kuis 2 */}
                              <span
                                className={`rounded px-1.5 py-0.5 font-bold ${
                                  q2 !== undefined
                                    ? 'bg-green-100 text-green-800'
                                    : 'bg-slate-100 text-slate-400'
                                }`}
                                title={q2 !== undefined ? `Kuis 2: ${q2}%` : 'Kuis 2 Belum'}
                              >
                                K2: {q2 !== undefined ? `${q2}%` : '—'}
                              </span>

                              {/* Kuis 3 */}
                              <span
                                className={`rounded px-1.5 py-0.5 font-bold ${
                                  q3 !== undefined
                                    ? 'bg-green-100 text-green-800'
                                    : 'bg-slate-100 text-slate-400'
                                }`}
                                title={q3 !== undefined ? `Kuis 3: ${q3}%` : 'Kuis 3 Belum'}
                              >
                                K3: {q3 !== undefined ? `${q3}%` : '—'}
                              </span>
                            </div>

                            {student.averageQuizScore !== null && (
                              <span className="text-[11px] font-semibold text-[#C2410C] mt-1 block">
                                Rata-rata: {student.averageQuizScore}%
                              </span>
                            )}
                          </td>

                          {/* Latihan Essay */}
                          <td className="px-4 py-4">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                                student.essayAnsweredCount === 6
                                  ? 'bg-green-100 text-green-800'
                                  : student.essayAnsweredCount > 0
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-slate-100 text-slate-500'
                              }`}
                            >
                              <FileText className="h-3 w-3" />
                              {student.essayAnsweredCount} / 6 Soal
                            </span>
                          </td>

                          {/* Aktivitas Terakhir */}
                          <td className="px-4 py-4">
                            <div className="max-w-[190px] truncate text-xs font-medium text-[#172033]" title={student.lastActivity}>
                              {student.lastActivity}
                            </div>
                            <div className="text-[11px] text-[#64748B] mt-0.5 flex items-center gap-1">
                              <Clock className="h-3 w-3 text-slate-400" />
                              {formatRelativeTime(student.lastSeen)}
                            </div>
                          </td>

                          {/* Aksi */}
                          <td className="px-4 py-4 text-center">
                            <button
                              type="button"
                              onClick={() => setSelectedStudentUid(student.uid)}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-orange-50 border border-[#F1E5D8] px-3 py-1.5 text-xs font-bold text-[#C2410C] hover:bg-[#C2410C] hover:text-white transition-colors"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              <span>Lihat Detail</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {/* 3.C. MODAL DETAIL AKTIVITAS MURID */}
          {selectedStudent && (
            <StudentDetailModal
              student={selectedStudent}
              onClose={() => setSelectedStudentUid(null)}
            />
          )}
        </div>
      )}

      {/* ======================================================== */}
      {/* TAB: REKAP PRESENSI KELAS                                */}
      {/* ======================================================== */}
      {activeTab === 'attendance_recap' && (
        <section aria-labelledby="attendance-recap-main-title">
          <h2 id="attendance-recap-main-title" className="sr-only">Rekap Presensi Siswa</h2>
          <TeacherAttendanceRecap
            institutionId={institutionId}
            attendances={attendances}
            students={studentRoster}
          />
        </section>
      )}

      {/* ======================================================== */}
      {/* TAB 2: REKAP KUIS 1, 2, 3                                */}
      {/* ======================================================== */}
      {activeTab === 'quiz_recap' && (
        <section aria-labelledby="quiz-recap-title">
          <h2 id="quiz-recap-title" className="sr-only">Rekap Kuis Kurikulum 1, 2, dan 3</h2>
          <TeacherCurriculumQuizRecap institutionId={institutionId} />
        </section>
      )}

      {/* ======================================================== */}
      {/* TAB 3: LATIHAN SOAL ESSAY                                */}
      {/* ======================================================== */}
      {activeTab === 'essay_recap' && (
        <section aria-labelledby="essay-recap-title">
          <h2 id="essay-recap-title" className="sr-only">Rekap Jawaban Essay & Penilaian</h2>
          <TeacherEssayRecap institutionId={institutionId} />
        </section>
      )}

      {/* ======================================================== */}
      {/* TAB 4: RIWAYAT PERCOBAAN KUIS (RAW FEED)                 */}
      {/* ======================================================== */}
      {activeTab === 'attempts' && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-[#F1E5D8] bg-white p-4 sm:p-6" aria-labelledby="data-status-title">
            <h2 id="data-status-title" className="text-lg font-bold text-[#172033]">Status Database Kuis</h2>
            {feed.status === 'loading' && (
              <div className="mt-3 space-y-2" role="status" aria-busy="true">
                <span className="sr-only">Memuat hasil yang telah diterima server...</span>
                <SkeletonBlock className="h-4 w-48 rounded" />
                <SkeletonBlock className="h-3 w-32 rounded" />
              </div>
            )}
            {feed.status === 'empty' && (
              <p className="mt-2 text-sm leading-6 text-[#475569]" role="status">
                Belum ada hasil kuis yang tercatat di server.
              </p>
            )}
            {feed.status === 'error' && (
              <p className="mt-2 text-sm leading-6 text-red-800" role="alert">
                {feed.error ?? 'Hasil kuis gagal dimuat.'}
              </p>
            )}
            {feed.status === 'ready' && (
              <p className="mt-2 text-sm leading-6 text-[#334155]" role="status">
                {feed.attempts.length} total percobaan kuis tercatat · Diperbarui {feed.updatedAt?.toLocaleString('id-ID') ?? 'waktu tidak tersedia'}.
              </p>
            )}
          </section>

          <section className="min-w-0 space-y-4" aria-labelledby="filters-title">
            <h2 id="filters-title" className="text-xl font-bold text-[#172033]">Filter Percobaan</h2>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <label className="min-w-0 text-sm font-semibold text-[#334155]">
                Modul
                <select value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[#94A3B8] bg-white px-3 text-sm text-[#172033]">
                  <option value="all">Semua modul</option>
                  {modules.map((m) => <option key={m} value={m}>{moduleLabel(m)}</option>)}
                </select>
              </label>
              <label className="min-w-0 text-sm font-semibold text-[#334155]">
                Aktivitas
                <select value={activityFilter} onChange={(e) => setActivityFilter(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[#94A3B8] bg-white px-3 text-sm text-[#172033]">
                  <option value="all">Semua aktivitas</option>
                  {activitiesList.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </label>
              <label className="min-w-0 text-sm font-semibold text-[#334155]">
                Jenis percobaan
                <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[#94A3B8] bg-white px-3 text-sm text-[#172033]">
                  <option value="all">Semua jenis</option>
                  {types.map((t) => <option key={t} value={t}>{attemptTypeLabel(t)}</option>)}
                </select>
              </label>
              <label className="min-w-0 text-sm font-semibold text-[#334155]">
                Versi soal
                <select value={versionFilter} onChange={(e) => setVersionFilter(e.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[#94A3B8] bg-white px-3 text-sm text-[#172033]">
                  <option value="all">Semua versi</option>
                  {versions.map((v) => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
            </div>
          </section>

          {/* Rincian Percobaan Jika Dipilih */}
          {selectedAttempt && (
            <AttemptDetails attempt={selectedAttempt} onClose={() => setSelectedAttemptId(null)} />
          )}

          {/* Tabel Percobaan */}
          <section className="rounded-2xl border border-[#F1E5D8] bg-white p-4 sm:p-6">
            <h3 className="text-lg font-bold text-[#172033] mb-4">
              Daftar Percobaan ({filteredAttempts.length})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm text-[#172033]">
                <thead className="bg-[#FFF8F0] text-xs font-bold uppercase text-[#64748B]">
                  <tr>
                    <th className="px-4 py-3">Nama Siswa</th>
                    <th className="px-4 py-3">Modul & Kuis</th>
                    <th className="px-4 py-3">Skor</th>
                    <th className="px-4 py-3">Nilai</th>
                    <th className="px-4 py-3">Waktu</th>
                    <th className="px-4 py-3 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E5D8]">
                  {filteredAttempts.map((attempt) => (
                    <tr key={attempt.id} className="hover:bg-orange-50/30">
                      <td className="px-4 py-3">
                        <div className="font-bold">{attempt.alias}</div>
                        <div className="text-xs text-[#64748B]">{attempt.className || 'Belum diatur'}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-xs">{moduleLabel(attempt.moduleId)}</div>
                        <div className="text-[11px] text-[#64748B]">{attempt.activityName}</div>
                      </td>
                      <td className="px-4 py-3 font-mono font-bold">
                        {attempt.score !== null && attempt.maxScore !== null
                          ? `${attempt.score} / ${attempt.maxScore}`
                          : '—'}
                      </td>
                      <td className="px-4 py-3 font-bold text-[#C2410C]">
                        {attempt.percent !== null ? `${attempt.percent}%` : '—'}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#64748B]">
                        {attempt.submittedAt ? formatRelativeTime(attempt.submittedAt) : formatServerTime(attempt.serverReceivedAt)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <button
                          type="button"
                          onClick={() => setSelectedAttemptId(attempt.id)}
                          className="rounded-lg bg-orange-100 px-3 py-1.5 text-xs font-bold text-[#C2410C] hover:bg-[#C2410C] hover:text-white transition-colors"
                        >
                          Rincian Butir
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

// =========================================================================
// 3.C. MODAL DETAIL AKTIVITAS MURID (Lengkap dengan Progres, Kuis, & Essay)
// =========================================================================
function StudentDetailModal({
  student,
  onClose,
}: {
  student: StudentAggregate;
  onClose: () => void;
}) {
  const [detailTab, setDetailTab] = useState<'progress' | 'attendance' | 'quizzes' | 'essays' | 'other'>('progress');
  const [expandedQuiz, setExpandedQuiz] = useState<'t1' | 't2' | 't3' | null>('t1');

  // State penilaian essay lokal di dalam modal
  const [essayScores, setEssayScores] = useState<Record<string, string>>({});
  const [essayFeedbacks, setEssayFeedbacks] = useState<Record<string, string>>({});
  const [savingEssayId, setSavingEssayId] = useState<string | null>(null);
  const [savedSuccessMsg, setSavedSuccessMsg] = useState<Record<string, string>>({});

  const handleSaveGrade = async (questionId: string) => {
    const sub = student.essaySubmissions[questionId];
    if (!sub) return;

    const scoreInput = essayScores[questionId] ?? (sub.teacherScore !== null && sub.teacherScore !== undefined ? String(sub.teacherScore) : '');
    const feedbackInput = essayFeedbacks[questionId] ?? sub.teacherFeedback ?? '';

    const scoreNum = scoreInput.trim() === '' ? null : Number(scoreInput);
    if (scoreNum !== null && (Number.isNaN(scoreNum) || scoreNum < 0 || scoreNum > 100)) {
      alert('Nilai harus berupa angka antara 0 dan 100.');
      return;
    }

    setSavingEssayId(questionId);
    try {
      await gradeEssaySubmission(sub.id, scoreNum, feedbackInput.trim());
      setSavedSuccessMsg((prev) => ({ ...prev, [questionId]: 'Nilai berhasil disimpan!' }));
      setTimeout(() => {
        setSavedSuccessMsg((prev) => {
          const next = { ...prev };
          delete next[questionId];
          return next;
        });
      }, 3000);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Gagal menyimpan nilai.');
    } finally {
      setSavingEssayId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="modal-student-title"
    >
      <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col rounded-3xl border border-[#F1E5D8] bg-white shadow-2xl overflow-hidden my-auto">
        {/* Header Modal */}
        <div className="flex items-start justify-between border-b border-[#F1E5D8] bg-[#FFF8F0] p-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-orange-100 px-2 py-0.5 text-xs font-bold text-[#C2410C]">
                {student.className}
              </span>
              {student.isActive ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-bold text-green-800">
                  <span className="h-1.5 w-1.5 rounded-full bg-green-600" /> Aktif
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
                  Belum Aktif
                </span>
              )}
            </div>
            <h2 id="modal-student-title" className="mt-1 text-2xl font-black text-[#172033]">
              {student.name}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-4 text-xs text-[#64748B]">
              <span className="flex items-center gap-1">
                <Mail className="h-3.5 w-3.5 text-slate-400" />
                {student.email || 'Email belum diatur'}
              </span>
              <span className="font-mono text-slate-400">
                UID: {student.uid}
              </span>
              <span className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                Terakhir: {formatRelativeTime(student.lastSeen)}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-[#CBD5E1] bg-white p-2 text-slate-600 hover:bg-slate-100 transition-colors"
            aria-label="Tutup detail murid"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tab di Dalam Modal */}
        <div className="flex border-b border-[#F1E5D8] bg-white px-6 pt-3 gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setDetailTab('progress')}
            className={`pb-3 px-3 text-xs sm:text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
              detailTab === 'progress'
                ? 'border-[#C2410C] text-[#C2410C]'
                : 'border-transparent text-[#64748B] hover:text-[#172033]'
            }`}
          >
            <CheckCircle2 className="h-4 w-4" />
            <span>Progres Materi ({student.progressPercent}%)</span>
          </button>

          <button
            type="button"
            onClick={() => setDetailTab('attendance')}
            className={`pb-3 px-3 text-xs sm:text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
              detailTab === 'attendance'
                ? 'border-[#C2410C] text-[#C2410C]'
                : 'border-transparent text-[#64748B] hover:text-[#172033]'
            }`}
          >
            <CalendarCheck className="h-4 w-4" />
            <span>Presensi ({student.attendances.length}x Hadir)</span>
          </button>

          <button
            type="button"
            onClick={() => setDetailTab('quizzes')}
            className={`pb-3 px-3 text-xs sm:text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
              detailTab === 'quizzes'
                ? 'border-[#C2410C] text-[#C2410C]'
                : 'border-transparent text-[#64748B] hover:text-[#172033]'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            <span>Hasil Kuis 1–3 ({student.quizzesCompletedCount}/3 Selesai)</span>
          </button>

          <button
            type="button"
            onClick={() => setDetailTab('essays')}
            className={`pb-3 px-3 text-xs sm:text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
              detailTab === 'essays'
                ? 'border-b-2 border-[#C2410C] text-[#C2410C]'
                : 'border-transparent text-[#64748B] hover:text-[#172033]'
            }`}
          >
            <FileText className="h-4 w-4" />
            <span>Latihan Essay ({student.essayAnsweredCount}/6 Dijawab)</span>
          </button>

          <button
            type="button"
            onClick={() => setDetailTab('other')}
            className={`pb-3 px-3 text-xs sm:text-sm font-bold transition-all border-b-2 flex items-center gap-1.5 ${
              detailTab === 'other'
                ? 'border-[#C2410C] text-[#C2410C]'
                : 'border-transparent text-[#64748B] hover:text-[#172033]'
            }`}
          >
            <Sparkles className="h-4 w-4" />
            <span>Aktivitas Lain & Lab</span>
          </button>
        </div>

        {/* Isi Modal (Scrollable) */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* ======================================================== */}
          {/* TAB DETAIL 1: PROGRES BELAJAR MATERI                    */}
          {/* ======================================================== */}
          {detailTab === 'progress' && (
            <div className="space-y-6">
              {/* Ringkasan Kelengkapan Materi */}
              <div className="rounded-2xl border border-[#F1E5D8] bg-[#FFF8F0] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-[#172033]">Kelengkapan Materi Struktur Atom</h3>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      Menampilkan status penyelesaian setiap subbab materi oleh murid ini.
                    </p>
                  </div>
                  <div className="text-right">
                    <span className="text-2xl font-black text-[#C2410C]">{student.progressPercent}%</span>
                    <span className="block text-xs text-[#64748B]">
                      {student.visitedSectionIds.length} dari {SECTIONS.length} Subbab
                    </span>
                  </div>
                </div>

                <div className="mt-3 h-2.5 w-full rounded-full bg-[#E2E8F0] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#C2410C] transition-all"
                    style={{ width: `${student.progressPercent}%` }}
                  />
                </div>
              </div>

              {/* Rincian per Topik (Topik 1, 2, 3) */}
              <div className="space-y-4">
                {TOPICS.map((topic) => {
                  const topicSections = SECTIONS.filter((s) => s.topicId === topic.id);
                  const completedInTopic = topicSections.filter((s) => student.visitedSectionIds.includes(s.id)).length;
                  const isAllDone = completedInTopic === topicSections.length && topicSections.length > 0;

                  return (
                    <div key={topic.id} className="rounded-2xl border border-[#E2E8F0] bg-white p-5">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                        <div>
                          <span className="text-xs font-bold uppercase tracking-wide text-[#C2410C]">
                            {topic.id.toUpperCase()}
                          </span>
                          <h4 className="font-bold text-[#172033] text-base">{topic.title}</h4>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-1 text-xs font-bold ${
                            isAllDone
                              ? 'bg-green-100 text-green-800'
                              : completedInTopic > 0
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {completedInTopic} / {topicSections.length} Selesai
                        </span>
                      </div>

                      {/* List Subbab */}
                      <ul className="mt-3 space-y-2">
                        {topicSections.map((sec, idx) => {
                          const isVisited = student.visitedSectionIds.includes(sec.id);
                          return (
                            <li
                              key={sec.id}
                              className={`flex items-center justify-between rounded-xl p-3 text-xs sm:text-sm ${
                                isVisited ? 'bg-green-50/60 border border-green-200' : 'bg-slate-50 border border-slate-200 text-slate-500'
                              }`}
                            >
                              <div className="flex items-center gap-2.5">
                                {isVisited ? (
                                  <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" />
                                ) : (
                                  <div className="h-4 w-4 rounded-full border border-slate-300 shrink-0" />
                                )}
                                <span>
                                  {idx + 1}. {sec.title}
                                </span>
                              </div>
                              <span className={`text-xs font-semibold ${isVisited ? 'text-green-700' : 'text-slate-400'}`}>
                                {isVisited ? 'Sudah dipelajari' : 'Belum dipelajari'}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB DETAIL: RIWAYAT PRESENSI KEHADIRAN                   */}
          {/* ======================================================== */}
          {detailTab === 'attendance' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#F1E5D8] bg-[#FFF8F0] p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-[#172033]">Catatan Kehadiran Siswa</h3>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    Riwayat presensi check-in pembelajaran di website ATOMIKA.
                  </p>
                </div>
                <div className="text-right">
                  <span className="text-xl font-black text-emerald-700">{student.attendances.length} Hari</span>
                  <span className="block text-xs text-[#64748B]">Tercatat Hadir</span>
                </div>
              </div>

              {student.attendances.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#CBD5E1] p-8 text-center">
                  <CalendarCheck className="mx-auto h-10 w-10 text-[#94A3B8]" />
                  <p className="mt-2 text-sm font-bold text-[#172033]">
                    Belum ada catatan presensi untuk siswa ini.
                  </p>
                  <p className="text-xs text-[#64748B] mt-1">
                    Siswa belum melakukan presensi di halaman Presensi Pembelajaran.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-[#F1E5D8]">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead className="bg-[#FFF8F0] text-[11px] font-bold uppercase text-[#64748B]">
                      <tr>
                        <th className="px-4 py-3">No</th>
                        <th className="px-4 py-3">Tanggal</th>
                        <th className="px-4 py-3">Waktu Presensi (WIB)</th>
                        <th className="px-4 py-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1E5D8]">
                      {student.attendances.map((att, idx) => {
                        let dateStr = att.dateKey;
                        let timeStr = '—';
                        try {
                          const d = parseAttendanceDate(att.attendedAt || att.checkedInAt);
                          dateStr = jakartaDateFormatter.format(d);
                          timeStr =
                            d.toLocaleTimeString('id-ID', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                              timeZone: 'Asia/Jakarta',
                            }) + ' WIB';
                        } catch {
                          // ignore
                        }
                        return (
                          <tr key={att.id || `${att.uid}_${att.dateKey}_${idx}`} className="hover:bg-slate-50">
                            <td className="px-4 py-3 text-slate-400 font-bold">{idx + 1}</td>
                            <td className="px-4 py-3 font-semibold text-[#172033]">{dateStr}</td>
                            <td className="px-4 py-3 font-bold text-emerald-800">{timeStr}</td>
                            <td className="px-4 py-3">
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                                Hadir
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB DETAIL 2: HASIL KUIS 1, 2, 3 (DENGAN BUTIR SOAL)    */}
          {/* ======================================================== */}
          {detailTab === 'quizzes' && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-[#F1E5D8] bg-[#FFF8F0] p-4 text-xs text-[#64748B]">
                💡 Tinjau hasil pengerjaan Kuis 1, 2, dan 3. Buka tombol rincian butir untuk melihat jawaban murid, kunci jawaban, dan pembahasan setiap nomor.
              </div>

              {/* Tiga Kartu Kuis Kurikulum */}
              <div className="space-y-4">
                {(['t1', 't2', 't3'] as const).map((modId) => {
                  const attempt = student.quizzes[modId];
                  const questions = QUIZ_QUESTIONS[modId] || [];
                  const isExpanded = expandedQuiz === modId;

                  return (
                    <div key={modId} className="rounded-2xl border border-[#E2E8F0] bg-white overflow-hidden shadow-2xs">
                      {/* Bar Kuis Header */}
                      <div className="flex flex-wrap items-center justify-between gap-3 p-5 bg-white">
                        <div>
                          <span className="text-xs font-bold uppercase tracking-wide text-[#C2410C]">
                            {modId.toUpperCase()}
                          </span>
                          <h4 className="text-base font-bold text-[#172033]">{moduleLabel(modId)}</h4>
                          {attempt ? (
                            <p className="text-xs text-[#64748B] mt-0.5">
                              Dikerjakan: {formatRelativeTime(attempt.submittedAt)} · Durasi: {attempt.elapsedSeconds ? `${Math.floor(attempt.elapsedSeconds / 60)}m ${attempt.elapsedSeconds % 60}s` : '—'}
                            </p>
                          ) : (
                            <p className="text-xs text-amber-700 font-medium mt-0.5">
                              Murid belum mengerjakan kuis ini.
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-3">
                          {attempt ? (
                            <div className="text-right">
                              <span className="text-2xl font-black text-[#C2410C]">{attempt.percent}%</span>
                              <span className="block text-xs font-bold text-[#64748B]">
                                {attempt.score} / {attempt.maxScore} Benar
                              </span>
                            </div>
                          ) : (
                            <span className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-bold text-slate-500">
                              Belum Dikerjakan
                            </span>
                          )}

                          {attempt && (
                            <button
                              type="button"
                              onClick={() => setExpandedQuiz(isExpanded ? null : modId)}
                              className="rounded-xl border border-[#CBD5E1] p-2 hover:bg-slate-50 transition-colors"
                              aria-label={isExpanded ? 'Tutup rincian' : 'Buka rincian'}
                            >
                              {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Expandable Butir Soal Kuis 1–5 */}
                      {attempt && isExpanded && (
                        <div className="border-t border-[#E2E8F0] bg-slate-50/50 p-5 space-y-4">
                          <h5 className="text-xs font-bold uppercase tracking-wider text-[#475569]">
                            Rincian Jawaban Soal 1 s/d {questions.length}
                          </h5>

                          <div className="space-y-4">
                            {questions.map((q, qIdx) => {
                              const selectedOptId = attempt.answers?.[q.id];
                              const isCorrect = selectedOptId === q.correct;
                              const selectedOpt = q.options.find((o) => o.id === selectedOptId);
                              const correctOpt = q.options.find((o) => o.id === q.correct);

                              return (
                                <article
                                  key={q.id}
                                  className={`rounded-xl border p-4 bg-white ${
                                    isCorrect ? 'border-green-200' : 'border-red-200'
                                  }`}
                                >
                                  <div className="flex items-center justify-between text-xs mb-1">
                                    <span className="font-bold text-[#64748B]">Soal {qIdx + 1}</span>
                                    <span
                                      className={`rounded-full px-2 py-0.5 font-bold ${
                                        isCorrect ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'
                                      }`}
                                    >
                                      {isCorrect ? '✓ Benar' : '✕ Belum Tepat'}
                                    </span>
                                  </div>

                                  <h6 className="font-bold text-sm text-[#172033] leading-relaxed">
                                    {q.prompt}
                                  </h6>

                                  <div className="mt-3 space-y-1.5 text-xs">
                                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                                      <span className="font-bold text-[#64748B]">Pilihan Murid: </span>
                                      {selectedOpt ? (
                                        <span className={`font-semibold ${isCorrect ? 'text-green-800' : 'text-red-700'}`}>
                                          {selectedOpt.id.toUpperCase()}. {selectedOpt.label}
                                        </span>
                                      ) : (
                                        <span className="text-slate-400 italic">Tidak dijawab</span>
                                      )}
                                    </div>

                                    {!isCorrect && (
                                      <div className="p-2.5 rounded-lg bg-green-50/70 border border-green-200 text-green-900">
                                        <span className="font-bold">Kunci Jawaban: </span>
                                        {correctOpt ? `${correctOpt.id.toUpperCase()}. ${correctOpt.label}` : '—'}
                                      </div>
                                    )}

                                    <div className="p-2.5 rounded-lg bg-orange-50/50 border border-orange-100 text-orange-950">
                                      <span className="font-bold">Pembahasan: </span>
                                      {q.explanation}
                                    </div>
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB DETAIL 3: LATIHAN SOAL ESSAY NOMOR 1–6               */}
          {/* ======================================================== */}
          {detailTab === 'essays' && (
            <div className="space-y-6">
              <div className="rounded-2xl border border-[#F1E5D8] bg-[#FFF8F0] p-4 text-xs text-[#64748B]">
                📝 Berikut jawaban essay murid nomor 1 sampai 6. Jawaban ditampilkan secara lengkap tanpa pemotongan. Guru dapat memberikan nilai (0–100) dan umpan balik manual secara langsung.
              </div>

              <div className="space-y-5">
                {ESSAY_QUESTIONS.map((q) => {
                  const sub = student.essaySubmissions[q.id];
                  const hasAnswer = Boolean(sub?.answer?.trim());
                  const isGrading = savingEssayId === q.id;
                  const currentScore = essayScores[q.id] ?? (sub?.teacherScore !== null && sub?.teacherScore !== undefined ? String(sub.teacherScore) : '');
                  const currentFeedback = essayFeedbacks[q.id] ?? sub?.teacherFeedback ?? '';
                  const successMsg = savedSuccessMsg[q.id];

                  return (
                    <article
                      key={q.id}
                      className="rounded-2xl border border-[#E2E8F0] bg-white p-5 shadow-2xs space-y-4"
                    >
                      {/* Header Soal Essay */}
                      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3">
                        <div>
                          <span className="text-xs font-bold uppercase tracking-wider text-[#C2410C]">
                            Soal {q.number} · {q.subtopicTitle}
                          </span>
                          <h4 className="text-sm font-bold text-[#172033] mt-1 leading-relaxed">
                            {q.prompt}
                          </h4>
                        </div>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-bold shrink-0 ${
                            hasAnswer
                              ? sub?.teacherScore !== null && sub?.teacherScore !== undefined
                                ? 'bg-green-100 text-green-800'
                                : 'bg-blue-100 text-blue-800'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {hasAnswer
                            ? sub?.teacherScore !== null && sub?.teacherScore !== undefined
                              ? `Dinilai: ${sub.teacherScore}/100`
                              : 'Sudah Dijawab (Belum Dinilai)'
                            : 'Belum Dijawab'}
                        </span>
                      </div>

                      {/* Jawaban Murid Lengkap */}
                      <div>
                        <h5 className="text-xs font-bold uppercase tracking-wider text-[#64748B] mb-1.5">
                          Jawaban Murid (Tersimpan {sub?.savedAt ? formatRelativeTime(sub.savedAt) : '—'}):
                        </h5>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs sm:text-sm leading-relaxed text-[#172033] whitespace-pre-wrap font-sans">
                          {hasAnswer ? sub?.answer : <span className="text-slate-400 italic">Murid belum mengisi jawaban untuk soal ini.</span>}
                        </div>
                      </div>

                      {/* Panduan Poin Jawaban (Guide Points) */}
                      {q.guidePoints && q.guidePoints.length > 0 && (
                        <div className="rounded-xl border border-orange-100 bg-orange-50/40 p-3 text-xs text-[#9A3412]">
                          <span className="font-bold block mb-1">Poin Rujukan Penilaian Guru:</span>
                          <ul className="list-disc list-inside space-y-0.5">
                            {q.guidePoints.map((point, i) => (
                              <li key={i}>{point}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Form Penilaian Guru Manual */}
                      {hasAnswer && (
                        <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-slate-50/70 p-4 space-y-3">
                          <h5 className="text-xs font-bold uppercase tracking-wider text-[#172033]">
                            Form Penilaian Guru Manual
                          </h5>

                          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                            <div>
                              <label className="text-xs font-semibold text-[#475569] block mb-1">
                                Skor (0–100):
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                placeholder="0 - 100"
                                value={currentScore}
                                onChange={(e) => setEssayScores((prev) => ({ ...prev, [q.id]: e.target.value }))}
                                className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
                              />
                            </div>
                            <div className="sm:col-span-3">
                              <label className="text-xs font-semibold text-[#475569] block mb-1">
                                Catatan / Umpan Balik Guru:
                              </label>
                              <input
                                type="text"
                                placeholder="Tuliskan apresiasi atau perbaikan konsep..."
                                value={currentFeedback}
                                onChange={(e) => setEssayFeedbacks((prev) => ({ ...prev, [q.id]: e.target.value }))}
                                className="w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-1">
                            {successMsg ? (
                              <span className="text-xs font-bold text-green-700 flex items-center gap-1">
                                <Check className="h-3.5 w-3.5" /> {successMsg}
                              </span>
                            ) : <span />}

                            <button
                              type="button"
                              onClick={() => handleSaveGrade(q.id)}
                              disabled={isGrading}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-[#C2410C] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#9A3412] disabled:opacity-50 transition-colors"
                            >
                              {isGrading ? 'Menyimpan...' : 'Simpan Penilaian'}
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB DETAIL 4: AKTIVITAS LAINNYA & LAB VIRTUAL           */}
          {/* ======================================================== */}
          {detailTab === 'other' && (
            <div className="space-y-6">
              {/* Praktikum Laboratorium Virtual */}
              <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5 space-y-3">
                <h3 className="text-base font-bold text-[#172033]">
                  Status Pembelajaran Interaktif & Laboratorium
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {/* Lab Partikel */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <span className="text-xs font-bold uppercase text-[#C2410C]">Topik 1</span>
                    <h4 className="font-bold text-sm text-[#172033] mt-1">Lab Partikel Atom</h4>
                    <span className="mt-2 inline-block rounded-md bg-green-100 px-2 py-0.5 text-xs font-bold text-green-800">
                      Tersedia di Platform
                    </span>
                  </div>

                  {/* Kalkulator Partikel */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <span className="text-xs font-bold uppercase text-[#C2410C]">Topik 2</span>
                    <h4 className="font-bold text-sm text-[#172033] mt-1">Kalkulator Notasi Atom</h4>
                    <span className="mt-2 inline-block rounded-md bg-green-100 px-2 py-0.5 text-xs font-bold text-green-800">
                      Tersedia di Platform
                    </span>
                  </div>

                  {/* Simulator Ion */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <span className="text-xs font-bold uppercase text-[#C2410C]">Topik 3</span>
                    <h4 className="font-bold text-sm text-[#172033] mt-1">Simulator Ion & Muatan</h4>
                    <span className="mt-2 inline-block rounded-md bg-green-100 px-2 py-0.5 text-xs font-bold text-green-800">
                      Tersedia di Platform
                    </span>
                  </div>
                </div>
              </div>

              {/* Posisi Terakhir & Ringkasan Aktivitas */}
              <div className="rounded-2xl border border-[#E2E8F0] bg-white p-5 space-y-3">
                <h3 className="text-base font-bold text-[#172033]">
                  Catatan Sesi & Navigasi Murid
                </h3>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm">
                  <div>
                    <dt className="text-[#64748B] font-semibold">Aktivitas Terakhir Dilakukan:</dt>
                    <dd className="font-bold text-[#172033] mt-0.5">{student.lastActivity || 'Belum tercatat'}</dd>
                  </div>
                  <div>
                    <dt className="text-[#64748B] font-semibold">Waktu Terakhir Mengakses:</dt>
                    <dd className="font-bold text-[#172033] mt-0.5">{student.lastSeen ? new Date(student.lastSeen).toLocaleString('id-ID') : 'Belum pernah mengakses'}</dd>
                  </div>
                  <div>
                    <dt className="text-[#64748B] font-semibold">Rute Halaman Terakhir:</dt>
                    <dd className="font-mono text-xs text-[#C2410C] mt-0.5">{student.lastPath || '/'}</dd>
                  </div>
                  <div>
                    <dt className="text-[#64748B] font-semibold">Status Penyelesaian:</dt>
                    <dd className="font-bold text-[#172033] mt-0.5">
                      {student.progressPercent >= 100 && student.quizzesCompletedCount >= 3 ? (
                        <span className="text-green-700">✓ Pembelajaran Struktur Atom Tuntas</span>
                      ) : (
                        <span className="text-amber-700">Sedang Berlangsung</span>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          )}
        </div>

        {/* Footer Modal */}
        <div className="flex items-center justify-end border-t border-[#F1E5D8] bg-[#FFF8F0] px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-[#C2410C] px-5 py-2 text-xs sm:text-sm font-bold text-white hover:bg-[#9A3412] transition-colors"
          >
            Tutup Detail Murid
          </button>
        </div>
      </div>
    </div>
  );
}

// Sub-komponen rincian percobaan kuis (Attempts Details)
function AttemptDetails({ attempt, onClose }: { attempt: TeacherQuizAttempt; onClose: () => void }) {
  const questions = getQuestionsForAttempt(attempt.questionVersion, attempt.moduleId);

  return (
    <section
      className="min-w-0 rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-xs sm:p-6"
      aria-labelledby="attempt-details-title"
      aria-live="polite"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wide text-[#C2410C]">Rincian percobaan kuis</p>
          <h3 id="attempt-details-title" className="mt-1 break-words text-lg font-bold text-[#172033]">
            {attempt.activityName}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-[#CBD5E1] text-[#172033] hover:bg-slate-50"
          aria-label="Tutup rincian percobaan"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <p className="mt-2 break-words text-sm text-[#475569]">
        {attempt.alias} {attempt.email ? `(${attempt.email})` : ''} · {attemptTypeLabel(attempt.attemptType)} · Versi {attempt.questionVersion ?? 'v1'}
      </p>

      {!questions ? (
        <p role="status" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          Bank soal versi {attempt.questionVersion ?? 'tidak tercatat'} untuk modul {moduleLabel(attempt.moduleId)} tidak tersedia.
        </p>
      ) : !attempt.answers ? (
        <p role="status" className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-950">
          Jawaban per butir tidak tersimpan pada percobaan ini.
        </p>
      ) : (
        <div className="mt-5 space-y-4">
          {questions.map((question, index) => {
            const selectedId = attempt.answers?.[question.id];
            const selectedOption = question.options.find((option) => option.id === selectedId);
            const correctOption = question.options.find((option) => option.id === question.correct);
            const isCorrect = selectedId === question.correct;

            return (
              <article key={question.id} className="min-w-0 rounded-xl border border-[#E2E8F0] p-4">
                <p className="text-xs font-bold uppercase tracking-wide text-[#475569]">Soal {index + 1}</p>
                <h4 className="mt-2 break-words text-sm font-bold leading-6 text-[#172033]">{question.prompt}</h4>
                <ul className="mt-3 space-y-2">
                  {question.options.map((option) => (
                    <li key={option.id} className="break-words rounded-lg bg-[#F8FAFC] p-3 text-sm leading-6 text-[#172033]">
                      <span className="font-bold uppercase">{option.id}. </span>
                      {option.label}
                      {option.id === selectedId && <span className="ml-1 font-semibold text-[#C2410C]">— Pilihan siswa</span>}
                      {option.id === question.correct && <span className="ml-1 font-semibold text-green-700">— Kunci jawaban</span>}
                    </li>
                  ))}
                </ul>
                <p className={`mt-3 text-sm font-bold ${
                  selectedOption ? isCorrect ? 'text-green-800' : 'text-red-800' : 'text-amber-900'
                }`}>
                  {selectedOption ? isCorrect ? 'Benar' : 'Belum tepat' : 'Jawaban tidak tersedia'}
                </p>
                <p className="mt-1 break-words text-sm leading-6 text-[#334155]">
                  Kunci: {correctOption ? `${correctOption.id.toUpperCase()}. ${correctOption.label}` : 'tidak tersedia'}
                </p>
                <p className="mt-2 break-words text-sm leading-6 text-[#334155]">
                  Pembahasan: {question.explanation}
                </p>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
