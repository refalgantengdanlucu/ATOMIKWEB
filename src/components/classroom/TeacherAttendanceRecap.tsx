import { useMemo, useState } from 'react';
import {
  CalendarCheck,
  CalendarDays,
  CheckCircle2,
  Download,
  Filter,
  Search,
  UserCheck,
  UserX,
  Users,
} from 'lucide-react';
import {
  getJakartaDateParts,
  parseAttendanceDate,
  parseAttendanceMillis,
  type GlobalAttendanceRecord,
} from '../../lib/firebase-db';

interface StudentInfo {
  uid: string;
  name: string;
  email: string;
  className: string;
}

interface TeacherAttendanceRecapProps {
  institutionId: string;
  attendances: GlobalAttendanceRecord[];
  students: StudentInfo[];
}

const jakartaDateFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});

const jakartaTimeFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function TeacherAttendanceRecap({
  institutionId: _institutionId,
  attendances,
  students,
}: TeacherAttendanceRecapProps) {
  const todayParts = useMemo(() => getJakartaDateParts(), []);
  const todayKey = todayParts.dateKey;

  const [activeSubTab, setActiveSubTab] = useState<'today' | 'missing' | 'all'>('today');
  const [searchQuery, setSearchQuery] = useState('');
  const [classFilter, setClassFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('all');

  // Daftar kelas unik
  const availableClasses = useMemo(() => {
    const set = new Set<string>();
    students.forEach((s) => {
      if (s.className && s.className !== 'Belum diatur' && s.className !== '—') {
        set.add(s.className);
      }
    });
    attendances.forEach((a) => {
      if (a.className && a.className !== 'Belum diatur' && a.className !== '—') {
        set.add(a.className);
      }
    });
    return Array.from(set).sort();
  }, [students, attendances]);

  // Daftar tanggal unik yang ada catatan presensi
  const availableDates = useMemo(() => {
    const map = new Map<string, string>(); // dateKey -> formatted
    attendances.forEach((a) => {
      if (!map.has(a.dateKey)) {
        try {
          const d = parseAttendanceDate(a.attendedAt || a.checkedInAt);
          map.set(a.dateKey, jakartaDateFormatter.format(d));
        } catch {
          map.set(a.dateKey, a.dateKey);
        }
      }
    });
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [attendances]);

  // Map nama/kelas fallback dari data student roster
  const studentMap = useMemo(() => {
    const map = new Map<string, StudentInfo>();
    students.forEach((s) => map.set(s.uid, s));
    return map;
  }, [students]);

  // Rekap kehadiran hari ini
  const todayAttendances = useMemo(() => {
    return attendances
      .filter((a) => a.dateKey === todayKey)
      .sort((a, b) => parseAttendanceMillis(b.attendedAt || b.checkedInAt) - parseAttendanceMillis(a.attendedAt || a.checkedInAt));
  }, [attendances, todayKey]);

  // Siswa yang belum presensi hari ini
  const missingTodayStudents = useMemo(() => {
    const attendedUids = new Set(todayAttendances.map((a) => a.uid));
    return students.filter((s) => !attendedUids.has(s.uid));
  }, [todayAttendances, students]);

  // Metrik statistik
  const metrics = useMemo(() => {
    const totalStudents = students.length;
    const attendedCount = todayAttendances.length;
    const missingCount = Math.max(0, totalStudents - attendedCount);
    const percentage = totalStudents > 0 ? Math.round((attendedCount / totalStudents) * 100) : 0;
    const totalHistory = attendances.length;

    return {
      totalStudents,
      attendedCount,
      missingCount,
      percentage,
      totalHistory,
    };
  }, [students, todayAttendances, attendances]);

  // Filter untuk Tab 1: Hari Ini
  const filteredToday = useMemo(() => {
    return todayAttendances.filter((record) => {
      const student = studentMap.get(record.uid);
      const studentClass = record.className || student?.className || '—';
      const studentName = record.name || record.userName || student?.name || 'Murid';
      const studentEmail = record.email || record.userEmail || student?.email || '';

      const matchesClass = classFilter === 'all' || studentClass === classFilter;
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        studentName.toLowerCase().includes(q) ||
        studentEmail.toLowerCase().includes(q) ||
        studentClass.toLowerCase().includes(q) ||
        record.uid.toLowerCase().includes(q);

      return matchesClass && matchesSearch;
    });
  }, [todayAttendances, studentMap, classFilter, searchQuery]);

  // Filter untuk Tab 2: Belum Presensi Hari Ini
  const filteredMissing = useMemo(() => {
    return missingTodayStudents.filter((student) => {
      const matchesClass = classFilter === 'all' || student.className === classFilter;
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch =
        !q ||
        student.name.toLowerCase().includes(q) ||
        student.email.toLowerCase().includes(q) ||
        student.className.toLowerCase().includes(q);

      return matchesClass && matchesSearch;
    });
  }, [missingTodayStudents, classFilter, searchQuery]);

  // Filter untuk Tab 3: Semua Riwayat
  const filteredAll = useMemo(() => {
    return attendances
      .filter((record) => {
        const matchesDate = dateFilter === 'all' || record.dateKey === dateFilter;
        const student = studentMap.get(record.uid);
        const studentClass = record.className || student?.className || '—';
        const matchesClass = classFilter === 'all' || studentClass === classFilter;

        const q = searchQuery.trim().toLowerCase();
        const studentName = record.name || record.userName || student?.name || 'Murid';
        const studentEmail = record.email || record.userEmail || student?.email || '';
        const matchesSearch =
          !q ||
          studentName.toLowerCase().includes(q) ||
          studentEmail.toLowerCase().includes(q) ||
          studentClass.toLowerCase().includes(q) ||
          record.uid.toLowerCase().includes(q);

        return matchesDate && matchesClass && matchesSearch;
      })
      .sort((a, b) => parseAttendanceMillis(b.attendedAt || b.checkedInAt) - parseAttendanceMillis(a.attendedAt || a.checkedInAt));
  }, [attendances, dateFilter, classFilter, searchQuery, studentMap]);

  // Download CSV
  const handleDownloadCSV = () => {
    const rows = [
      ['Tanggal (WIB)', 'Waktu (WIB)', 'Nama Murid', 'Email', 'Kelas', 'UID', 'Status Kehadiran'],
      ...filteredAll.map((rec) => {
        const student = studentMap.get(rec.uid);
        const name = rec.name || rec.userName || student?.name || 'Murid';
        const email = rec.email || rec.userEmail || student?.email || '—';
        const cls = rec.className || student?.className || '—';
        let dateStr = rec.dateKey;
        let timeStr = '—';
        try {
          const d = parseAttendanceDate(rec.attendedAt || rec.checkedInAt);
          dateStr = jakartaDateFormatter.format(d);
          timeStr = jakartaTimeFormatter.format(d);
        } catch {
          // ignore
        }
        return [dateStr, timeStr, name, email, cls, rec.uid, 'Hadir'];
      }),
    ];

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      rows.map((e) => e.map((val) => `"${String(val).replace(/"/g, '""')}"`).join(',')).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `rekap_presensi_atomika_${todayKey}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      {/* 4 KARTU RINGKASAN PRESENSI */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {/* Hadir Hari Ini */}
        <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Hadir Hari Ini</span>
            <div className="rounded-xl bg-emerald-100 p-2 text-emerald-700">
              <CalendarCheck className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-2xl font-black text-emerald-700 sm:text-3xl">{metrics.attendedCount}</p>
          <p className="mt-1 text-xs text-[#64748B]">Siswa check-in hari ini</p>
        </div>

        {/* Belum Presensi */}
        <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Belum Hadir</span>
            <div className="rounded-xl bg-amber-100 p-2 text-amber-700">
              <UserX className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-2xl font-black text-amber-700 sm:text-3xl">{metrics.missingCount}</p>
          <p className="mt-1 text-xs text-[#64748B]">Belum tercatat hari ini</p>
        </div>

        {/* Persentase Kehadiran */}
        <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Tingkat Kehadiran</span>
            <div className="rounded-xl bg-blue-100 p-2 text-blue-700">
              <UserCheck className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-2xl font-black text-[#172033] sm:text-3xl">{metrics.percentage}%</p>
          <p className="mt-1 text-xs text-[#64748B]">Dari total {metrics.totalStudents} murid</p>
        </div>

        {/* Total Log Presensi */}
        <div className="rounded-2xl border border-[#F1E5D8] bg-white p-4 shadow-2xs sm:p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-[#64748B]">Total Log Masuk</span>
            <div className="rounded-xl bg-purple-100 p-2 text-purple-700">
              <CalendarDays className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-2xl font-black text-purple-700 sm:text-3xl">{metrics.totalHistory}</p>
          <p className="mt-1 text-xs text-[#64748B]">Semua catatan presensi</p>
        </div>
      </div>

      {/* PANEL UTAMA REKAP PRESENSI */}
      <section className="rounded-3xl border border-[#F1E5D8] bg-white p-5 shadow-xs sm:p-8" aria-labelledby="attendance-recap-title">
        {/* Header & Sub-tab navigasi */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#F1E5D8] pb-5">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-800">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              <span>Realtime Attendance Sync</span>
            </div>
            <h3 id="attendance-recap-title" className="mt-1 text-xl font-bold text-[#172033]">
              Rekap Kehadiran Presensi Pembelajaran
            </h3>
            <p className="mt-1 text-xs sm:text-sm text-[#475569]">
              Memantau daftar kehadiran murid secara otomatis melalui waktu server zona Asia/Jakarta (WIB).
            </p>
          </div>

          <button
            type="button"
            onClick={handleDownloadCSV}
            disabled={filteredAll.length === 0}
            className="inline-flex items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#172033] shadow-2xs hover:bg-slate-50 transition-colors disabled:opacity-50"
          >
            <Download className="h-4 w-4 text-[#C2410C]" />
            <span>Ekspor CSV</span>
          </button>
        </div>

        {/* Sub-tab: Hari Ini | Belum Presensi | Semua Riwayat */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setActiveSubTab('today')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
                activeSubTab === 'today'
                  ? 'bg-[#C2410C] text-white shadow-2xs'
                  : 'bg-orange-50 text-[#C2410C] hover:bg-orange-100'
              }`}
            >
              Hadir Hari Ini ({todayAttendances.length})
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('missing')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
                activeSubTab === 'missing'
                  ? 'bg-[#C2410C] text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Belum Hadir Hari Ini ({missingTodayStudents.length})
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('all')}
              className={`rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
                activeSubTab === 'all'
                  ? 'bg-[#C2410C] text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Semua Riwayat Presensi ({attendances.length})
            </button>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-3">
            {/* Search */}
            <div className="relative min-w-[200px]">
              <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-[#94A3B8]" />
              <input
                type="text"
                placeholder="Cari murid / kelas..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-xl border border-[#CBD5E1] bg-white py-1.5 pl-8 pr-3 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-2 text-xs text-[#94A3B8] hover:text-[#172033]"
                >
                  ✕
                </button>
              )}
            </div>

            {/* Filter Kelas */}
            <div className="flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-[#64748B]" />
              <select
                value={classFilter}
                onChange={(e) => setClassFilter(e.target.value)}
                className="rounded-xl border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
              >
                <option value="all">Semua Kelas</option>
                {availableClasses.map((cls) => (
                  <option key={cls} value={cls}>
                    {cls}
                  </option>
                ))}
              </select>
            </div>

            {/* Filter Tanggal (hanya pada tab 'all') */}
            {activeSubTab === 'all' && (
              <select
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="rounded-xl border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs sm:text-sm text-[#172033] focus:border-[#C2410C] focus:outline-hidden"
              >
                <option value="all">Semua Tanggal</option>
                {availableDates.map(([dKey, dLabel]) => (
                  <option key={dKey} value={dKey}>
                    {dLabel}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* TABEL KONTEN BERDASARKAN SUB-TAB */}
        <div className="mt-5 overflow-x-auto">
          {/* 1. TAB HADIR HARI INI */}
          {activeSubTab === 'today' && (
            filteredToday.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#CBD5E1] p-12 text-center">
                <CalendarCheck className="mx-auto h-12 w-12 text-[#94A3B8]" />
                <p className="mt-3 text-base font-bold text-[#172033]">
                  {searchQuery || classFilter !== 'all'
                    ? 'Tidak ada siswa yang sesuai dengan filter pencarian.'
                    : 'Belum ada murid yang melakukan presensi hari ini.'}
                </p>
                <p className="mt-1 text-sm text-[#64748B]">
                  Ketika murid membuka halaman Presensi dan mengklik tombol presensi, kehadiran mereka akan langsung tercatat di sini secara realtime.
                </p>
              </div>
            ) : (
              <table className="w-full text-left text-sm text-[#172033]">
                <thead className="bg-[#FFF8F0] text-xs font-bold uppercase tracking-wider text-[#64748B]">
                  <tr>
                    <th className="rounded-l-xl px-4 py-3.5">No</th>
                    <th className="px-4 py-3.5">Nama Murid</th>
                    <th className="px-4 py-3.5">Kelas</th>
                    <th className="px-4 py-3.5">Waktu Presensi (WIB)</th>
                    <th className="px-4 py-3.5">Status</th>
                    <th className="rounded-r-xl px-4 py-3.5">UID Akun</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E5D8]">
                  {filteredToday.map((record, idx) => {
                    const student = studentMap.get(record.uid);
                    const name = record.name || record.userName || student?.name || 'Murid';
                    const email = record.email || record.userEmail || student?.email || '';
                    const className = record.className || student?.className || '—';

                    let timeDisplay = '—';
                    try {
                      const d = parseAttendanceDate(record.attendedAt || record.checkedInAt);
                      timeDisplay = jakartaTimeFormatter.format(d) + ' WIB';
                    } catch {
                      // ignore
                    }

                    return (
                      <tr key={record.id || `${record.uid}_${record.dateKey}`} className="hover:bg-orange-50/30 transition-colors">
                        <td className="px-4 py-3.5 text-xs font-bold text-slate-400">{idx + 1}</td>
                        <td className="px-4 py-3.5">
                          <div className="font-bold text-[#172033]">{name}</div>
                          {email && <div className="text-xs text-[#64748B]">{email}</div>}
                        </td>
                        <td className="px-4 py-3.5 text-xs font-semibold text-[#475569]">
                          <span className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700">
                            {className}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-xs font-bold text-emerald-800">
                          {timeDisplay}
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                            Hadir
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-400">
                          {record.uid.slice(0, 10)}...
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          )}

          {/* 2. TAB BELUM HADIR HARI INI */}
          {activeSubTab === 'missing' && (
            filteredMissing.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#CBD5E1] p-12 text-center">
                <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
                <p className="mt-3 text-base font-bold text-[#172033]">
                  Luar biasa! Seluruh murid sudah melakukan presensi hari ini.
                </p>
                <p className="mt-1 text-sm text-[#64748B]">
                  Semua murid yang terdaftar telah mencatatkan kehadiran di sesi pembelajaran.
                </p>
              </div>
            ) : (
              <table className="w-full text-left text-sm text-[#172033]">
                <thead className="bg-[#FFF8F0] text-xs font-bold uppercase tracking-wider text-[#64748B]">
                  <tr>
                    <th className="rounded-l-xl px-4 py-3.5">No</th>
                    <th className="px-4 py-3.5">Nama Murid</th>
                    <th className="px-4 py-3.5">Kelas</th>
                    <th className="px-4 py-3.5">Status Kehadiran</th>
                    <th className="rounded-r-xl px-4 py-3.5">UID Akun</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E5D8]">
                  {filteredMissing.map((student, idx) => (
                    <tr key={student.uid} className="hover:bg-orange-50/30 transition-colors">
                      <td className="px-4 py-3.5 text-xs font-bold text-slate-400">{idx + 1}</td>
                      <td className="px-4 py-3.5">
                        <div className="font-bold text-[#172033]">{student.name}</div>
                        {student.email && <div className="text-xs text-[#64748B]">{student.email}</div>}
                      </td>
                      <td className="px-4 py-3.5 text-xs font-semibold text-[#475569]">
                        <span className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700">
                          {student.className}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800">
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                          Belum Presensi
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-400">
                        {student.uid.slice(0, 10)}...
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}

          {/* 3. TAB SEMUA RIWAYAT */}
          {activeSubTab === 'all' && (
            filteredAll.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#CBD5E1] p-12 text-center">
                <Users className="mx-auto h-12 w-12 text-[#94A3B8]" />
                <p className="mt-3 text-base font-bold text-[#172033]">
                  Tidak ada riwayat presensi yang ditemukan.
                </p>
                <p className="mt-1 text-sm text-[#64748B]">
                  Silakan periksa filter pencarian atau tanggal yang dipilih.
                </p>
              </div>
            ) : (
              <table className="w-full text-left text-sm text-[#172033]">
                <thead className="bg-[#FFF8F0] text-xs font-bold uppercase tracking-wider text-[#64748B]">
                  <tr>
                    <th className="rounded-l-xl px-4 py-3.5">No</th>
                    <th className="px-4 py-3.5">Tanggal</th>
                    <th className="px-4 py-3.5">Nama Murid</th>
                    <th className="px-4 py-3.5">Kelas</th>
                    <th className="px-4 py-3.5">Waktu Check-in</th>
                    <th className="px-4 py-3.5">Status</th>
                    <th className="rounded-r-xl px-4 py-3.5">UID</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E5D8]">
                  {filteredAll.map((record, idx) => {
                    const student = studentMap.get(record.uid);
                    const name = record.name || record.userName || student?.name || 'Murid';
                    const email = record.email || record.userEmail || student?.email || '';
                    const className = record.className || student?.className || '—';

                    let dateDisplay = record.dateKey;
                    let timeDisplay = '—';
                    try {
                      const d = parseAttendanceDate(record.attendedAt || record.checkedInAt);
                      dateDisplay = jakartaDateFormatter.format(d);
                      timeDisplay = jakartaTimeFormatter.format(d) + ' WIB';
                    } catch {
                      // ignore
                    }

                    return (
                      <tr key={record.id || `${record.uid}_${record.dateKey}`} className="hover:bg-orange-50/30 transition-colors">
                        <td className="px-4 py-3.5 text-xs font-bold text-slate-400">{idx + 1}</td>
                        <td className="px-4 py-3.5 text-xs font-semibold text-[#172033]">
                          {dateDisplay}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-bold text-[#172033]">{name}</div>
                          {email && <div className="text-xs text-[#64748B]">{email}</div>}
                        </td>
                        <td className="px-4 py-3.5 text-xs font-semibold text-[#475569]">
                          <span className="rounded-lg bg-slate-100 px-2 py-1 text-slate-700">
                            {className}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-xs font-bold text-emerald-800">
                          {timeDisplay}
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold text-emerald-800">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
                            Hadir
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-400">
                          {record.uid.slice(0, 10)}...
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          )}
        </div>
      </section>
    </div>
  );
}
