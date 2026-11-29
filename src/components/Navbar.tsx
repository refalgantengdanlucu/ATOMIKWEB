import { NavLink, useLocation, Link, useNavigate } from 'react-router-dom';
import { Home, BookOpen, Atom, HelpCircle, Award, Sparkles, ClipboardCheck, LogOut, GraduationCap, LogIn, Menu, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAccess } from '../lib/access-context';
import { useTeacherAccess } from '../panel-guru/useTeacherAccess';

interface NavbarProps {
  open: boolean;
  onClose: () => void;
  onToggle: () => void;
}

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
  aliases?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Beranda', icon: Home },
  { to: '/materi', label: 'Materi', icon: BookOpen },
  {
    to: '/laboratorium',
    label: 'Laboratorium',
    icon: Atom,
    aliases: ['/lab'],
  },
  { to: '/kuis', label: 'Kuis', icon: HelpCircle },
  { to: '/progres', label: 'Progres', icon: Award },
  {
    to: '/presensi',
    label: 'Presensi',
    icon: ClipboardCheck,
  },
];

export function Navbar({ open, onClose, onToggle }: NavbarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { profile, exit } = useAccess();
  const teacherAccess = useTeacherAccess();
  const [logoutError, setLogoutError] = useState('');
  const [confirmation, setConfirmation] = useState<'account-logout' | 'site-exit' | null>(null);
  const confirmationCancelRef = useRef<HTMLButtonElement>(null);
  const confirmationDialogRef = useRef<HTMLDivElement>(null);
  const menuCloseRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const navigationRef = useRef<HTMLElement | null>(null);
  const activeLinkRef = useRef<HTMLAnchorElement | null>(null);
  const activeIndicatorRef = useRef<HTMLSpanElement | null>(null);
  const navItems = teacherAccess === 'allowed'
    ? [...NAV_ITEMS, { to: '/panel-guru', label: 'Panel Guru', icon: GraduationCap }]
    : NAV_ITEMS;

  useEffect(() => {
    if (!open) return;

    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    menuCloseRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }

      if (event.key !== 'Tab') return;

      const focusableItems = drawerRef.current?.querySelectorAll<HTMLElement>(
        'a[href], button:not(:disabled)',
      );
      if (!focusableItems?.length) return;

      const firstItem = focusableItems[0];
      const lastItem = focusableItems[focusableItems.length - 1];
      if (!drawerRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        firstItem.focus();
      } else if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!confirmation) return;

    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    confirmationCancelRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setConfirmation(null);
        return;
      }

      if (event.key !== 'Tab') return;

      const buttons = confirmationDialogRef.current?.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      );
      if (!buttons?.length) return;

      const firstButton = buttons[0];
      const lastButton = buttons[buttons.length - 1];
      if (!confirmationDialogRef.current?.contains(document.activeElement)) {
        event.preventDefault();
        firstButton.focus();
      } else if (event.shiftKey && document.activeElement === firstButton) {
        event.preventDefault();
        lastButton.focus();
      } else if (!event.shiftKey && document.activeElement === lastButton) {
        event.preventDefault();
        firstButton.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      previousFocus?.focus();
    };
  }, [confirmation]);

  const handleExit = async () => {
    setLogoutError('');
    try {
      await exit();
      navigate('/', { replace: true });
    } catch (error) {
      console.error('Gagal mengakhiri sesi:', error);
      setLogoutError('Sesi belum dapat diakhiri. Silakan coba lagi.');
    }
  };

  // Memeriksa status aktif rute saat ini
  const checkIsActive = (item: NavItem) => {
    const current = location.pathname;
    if (item.to === '/') {
      return current === '/' || current === '';
    }
    if (current.startsWith(item.to)) {
      return true;
    }
    if (item.aliases) {
      return item.aliases.some((alias) => current.startsWith(alias));
    }
    return false;
  };

  useLayoutEffect(() => {
    const navigation = navigationRef.current;
    const indicator = activeIndicatorRef.current;
    if (!navigation || !indicator) return;

    const updateIndicator = () => {
      const activeLink = activeLinkRef.current;
      if (!activeLink) {
        indicator.style.opacity = '0';
        return;
      }

      const navigationBounds = navigation.getBoundingClientRect();
      const activeLinkBounds = activeLink.getBoundingClientRect();
      const left = activeLinkBounds.left - navigationBounds.left + navigation.scrollLeft;
      const top = activeLinkBounds.top - navigationBounds.top + navigation.scrollTop;

      indicator.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      indicator.style.width = `${activeLinkBounds.width}px`;
      indicator.style.height = `${activeLinkBounds.height}px`;
      indicator.style.borderRadius = '9999px';
      indicator.style.opacity = '1';
    };

    updateIndicator();
    const resizeObserver = new ResizeObserver(updateIndicator);
    resizeObserver.observe(navigation);
    if (activeLinkRef.current) resizeObserver.observe(activeLinkRef.current);
    navigation.addEventListener('scroll', updateIndicator, { passive: true });
    window.addEventListener('resize', updateIndicator);

    return () => {
      resizeObserver.disconnect();
      navigation.removeEventListener('scroll', updateIndicator);
      window.removeEventListener('resize', updateIndicator);
    };
  }, [open, location.pathname, navItems.length]);

  return (
    <>
      <button
        type="button"
        onClick={onToggle}
        className="fixed right-3 top-3 z-[60] inline-flex h-11 w-11 items-center justify-center rounded-2xl border border-[#F1E5D8] bg-white text-[#9A3412] shadow-md transition-colors hover:bg-[#FFF1E2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C2410C]"
        aria-label={open ? 'Tutup navigasi' : 'Buka navigasi'}
        aria-expanded={open}
        aria-controls="site-navigation-drawer"
      >
        {open
          ? <X className="h-5 w-5" aria-hidden="true" />
          : <Menu className="h-5 w-5" aria-hidden="true" />}
      </button>
      {open && (
        <button
          type="button"
          onClick={onClose}
          className="fixed inset-0 z-40 cursor-default bg-slate-950/40 backdrop-blur-[1px]"
          aria-label="Tutup menu navigasi"
        />
      )}
      <header
        ref={drawerRef}
        aria-label="Navigasi ATOMIKA"
        id="site-navigation-drawer"
        aria-hidden={!open}
        inert={!open}
        className={`fixed bottom-0 left-0 top-0 z-50 flex h-dvh w-[min(84vw,280px)] flex-col rounded-r-[2rem] border-r border-white/15 bg-gradient-to-b from-[#C2410C] via-[#B63B0B] to-[#9A3412] p-2 text-white shadow-[0_16px_48px_rgba(87,35,13,0.28)] transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          open ? 'translate-x-0' : '-translate-x-full pointer-events-none'
        }`}
      >
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col items-stretch gap-3 px-1">
        <div className="flex min-w-0 items-start gap-1">
        <Link
          to="/"
          onClick={onClose}
          className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFF8F0]"
          aria-label="ATOMIKA Beranda"
        >
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/15 text-white shadow-inner shadow-white/10 transition-transform duration-200 group-hover:scale-105">
            <svg
              className="h-6 w-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" fill="#FFF8F0" />
              <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(30 12 12)" />
              <ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-30 12 12)" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-extrabold text-lg tracking-tight text-white">ATOMIKA</span>
              <span className="inline-flex items-center rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold text-[#FFF8F0]">
                Fase E
              </span>
            </div>
            <p className="mt-0.5 whitespace-nowrap text-[10px] leading-none text-orange-100">
              Struktur Atom Interaktif SMA/MA
            </p>
          </div>
        </Link>
        <button
          ref={menuCloseRef}
          type="button"
          onClick={onClose}
          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-orange-50/85 transition-colors hover:bg-white/12 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FFF8F0]"
          aria-label="Tutup navigasi"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
        </div>

        <nav
          ref={navigationRef}
          aria-label="Navigasi Utama"
          className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col items-stretch gap-1 overflow-y-auto py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <span
            ref={activeIndicatorRef}
            aria-hidden="true"
            className="pointer-events-none absolute left-0 top-0 z-0 rounded-full bg-[#FFF1E2] opacity-0 shadow-[0_5px_18px_rgba(255,237,213,0.22)] transition-[transform,width,height,border-radius,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
          />
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = checkIsActive(item);
            const label = item.label;

            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={onClose}
                ref={active ? activeLinkRef : undefined}
                title={label}
                aria-label={label}
                className={`group relative z-10 flex h-[46px] min-h-[46px] w-full shrink-0 items-center gap-3 rounded-full px-3 text-sm font-semibold transition-[background-color,color,transform,box-shadow] duration-[250ms] ease-out ${
                  active
                    ? 'text-[#9A3412]'
                    : 'text-orange-50/85 hover:bg-white/12 hover:text-white'
                } hover:scale-[1.03]`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon
                  className={`h-[18px] w-[18px] shrink-0 transition-transform duration-200 group-hover:scale-110 ${
                    active ? 'text-[#C2410C]' : 'text-orange-100'
                  }`}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">
                  {label}
                </span>
              </NavLink>
            );
          })}
        </nav>

        <div className="flex w-full shrink-0 flex-col gap-2 border-t border-white/15 pt-3">
          <button
            type="button"
            onClick={() => {
              onClose();
              setConfirmation('site-exit');
            }}
            className="inline-flex min-h-11 w-full shrink-0 items-center gap-3 rounded-2xl border border-white/15 px-3 text-sm font-semibold text-orange-50 transition-colors hover:bg-white/12"
            aria-label="Keluar dari situs"
            aria-haspopup="dialog"
          >
            <LogOut className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            <span>Keluar dari situs</span>
          </button>
          {profile ? (
            <>
              <div className="min-w-0 px-2 text-left">
                <p className="truncate text-xs font-bold text-white">{profile.name}</p>
                <p className="truncate text-[10px] text-orange-100">
                  {profile.role === 'teacher' ? 'Guru' : `Siswa · ${profile.className}`}
                </p>
              </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                setConfirmation('account-logout');
              }}
              className="inline-flex min-h-11 w-full shrink-0 items-center gap-3 rounded-2xl border border-white/15 px-3 text-sm font-semibold text-orange-50 transition-colors hover:bg-white/12"
              title="Keluar dari akun"
              aria-label="Keluar dari akun"
              aria-haspopup="dialog"
            >
              <LogOut className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
              <span>Keluar dari akun</span>
            </button>
            </>
          ) : (
            <Link
              to="/login"
              onClick={onClose}
              aria-label="Masuk ke akun ATOMIKA"
              title="Masuk ke akun ATOMIKA"
              className="inline-flex min-h-11 w-full shrink-0 items-center gap-3 rounded-2xl bg-[#FFF1E2] px-3 text-sm font-bold text-[#9A3412] shadow-sm transition-colors hover:bg-white"
            >
              <LogIn className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
              <span>Masuk</span>
            </Link>
          )}

          <div className="hidden items-center gap-2 px-2 text-[11px] text-orange-100/85 2xl:flex">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-orange-200" aria-hidden="true" />
            <span>Kimia SMA/MA</span>
          </div>

        </div>
      </div>
      {logoutError && (
        <p role="alert" className="fixed right-3 top-16 z-[60] rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-700 shadow-sm">
          {logoutError}
        </p>
      )}
      </header>
      {confirmation && createPortal(
        <div
          className="fixed inset-0 z-[9998] bg-slate-950/50 backdrop-blur-[2px]"
          onClick={() => setConfirmation(null)}
          role="presentation"
        >
          <div
            ref={confirmationDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirmation-dialog-title"
            aria-describedby="confirmation-dialog-description"
            className="fixed left-1/2 top-1/2 z-[9999] max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] max-w-[420px] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-[#F1E5D8] bg-white p-5 shadow-2xl sm:p-7"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start gap-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#FFEDD5] text-[#C2410C]">
                <LogOut className="h-5 w-5" aria-hidden="true" />
              </span>
              <div>
                <h2 id="confirmation-dialog-title" className="text-lg font-bold text-[#172033] sm:text-xl">
                  {confirmation === 'site-exit'
                    ? 'Apakah Anda yakin ingin keluar dari situs?'
                    : 'Yakin Ingin Keluar?'}
                </h2>
                <p id="confirmation-dialog-description" className="mt-2 text-sm leading-6 text-[#475569]">
                  {confirmation === 'site-exit'
                    ? 'Pastikan Anda sudah login agar progres dan jawaban Anda dapat direkam.'
                    : 'Apakah kamu yakin ingin keluar dari akunmu? Pastikan pekerjaan atau aktivitasmu sudah tersimpan.'}
                </p>
              </div>
            </div>
            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
              <button
                ref={confirmationCancelRef}
                type="button"
                onClick={() => setConfirmation(null)}
                className="min-h-11 rounded-lg border border-[#E2E8F0] bg-white px-5 text-sm font-semibold text-[#475569] transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#64748B]"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  const shouldLeaveSite = confirmation === 'site-exit';
                  setConfirmation(null);
                  if (shouldLeaveSite) {
                    window.location.replace('about:blank');
                  } else {
                    void handleExit();
                  }
                }}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[#C2410C] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#9A3412] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C2410C]"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                {confirmation === 'site-exit' ? 'Ya, keluar' : 'Ya, Keluar'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
