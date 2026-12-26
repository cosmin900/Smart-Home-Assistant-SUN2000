import { useCallback, useEffect, useState } from 'react';
import { btnGhostCls } from './ui.js';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'hh-install-dismissed';

type Platform = 'ios' | 'android' | 'desktop';

function detectPlatform(): Platform {
  const ua = window.navigator.userAgent;
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/android/i.test(ua)) return 'android';
  return 'desktop';
}

function isStandaloneNow(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

const STEPS: Record<Platform, string[]> = {
  ios: [
    'Apasa butonul de partajare (patratul cu sageata in sus), jos in Safari.',
    'Alege „Adauga pe ecranul principal”.',
    'Apasa „Adauga” — gata, ai iconita pe ecran.',
  ],
  android: [
    'Apasa meniul ⋮ din coltul din dreapta sus, in Chrome.',
    'Alege „Adauga pe ecranul de pornire” sau „Instaleaza aplicatia”.',
    'Confirma — gata, ai iconita pe ecran.',
  ],
  desktop: [
    'Apasa meniul ⋮ (Chrome) sau … (Edge), in dreapta sus.',
    'Alege „Instaleaza Home Hub” sau „Salveaza si distribuie” → „Creeaza comanda rapida”.',
    'Confirma — gasesti Home Hub pe desktop.',
  ],
};

export interface InstallCtl {
  standalone: boolean;
  visible: boolean;
  showSteps: boolean;
  platform: Platform;
  open: () => void;
  dismiss: () => void;
  install: () => void;
}

export function useInstallPrompt(): InstallCtl {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [standalone] = useState<boolean>(() => isStandaloneNow());
  const [dismissed, setDismissed] = useState<boolean>(() => localStorage.getItem(DISMISS_KEY) === '1');
  const [forceShow, setForceShow] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [platform] = useState<Platform>(() => detectPlatform());

  useEffect(() => {
    const onBip = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setForceShow(false);
      localStorage.setItem(DISMISS_KEY, '1');
      setDismissed(true);
    };
    window.addEventListener('beforeinstallprompt', onBip);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBip);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const open = useCallback(() => setForceShow(true), []);

  const dismiss = useCallback(() => {
    localStorage.setItem(DISMISS_KEY, '1');
    setDismissed(true);
    setForceShow(false);
    setShowSteps(false);
  }, []);

  const install = useCallback(() => {
    if (!deferred) {
      setShowSteps((v) => !v);
      return;
    }
    void (async () => {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferred(null);
        setForceShow(false);
      } else {
        dismiss();
      }
    })();
  }, [deferred, dismiss]);

  return {
    standalone,
    visible: !standalone && (forceShow || !dismissed),
    showSteps,
    platform,
    open,
    dismiss,
    install,
  };
}

export function InstallBanner({ ctl }: { ctl: InstallCtl }) {
  if (!ctl.visible) return null;
  return (
    <div className="mb-6 rounded-2xl border border-edge bg-panel p-5">
      <div className="text-lg font-semibold">Vrei Home Hub pe ecran, ca o aplicatie?</div>
      <p className="mt-1 text-sm text-slate-400">
        O deschizi direct de pe {ctl.platform === 'desktop' ? 'desktop' : 'ecranul principal'}, fara sa mai
        cauti prin browser.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          onClick={ctl.install}
          className="rounded-xl bg-accent px-5 py-3 text-base font-semibold text-black"
        >
          Da, pune-o aici
        </button>
        <button onClick={ctl.dismiss} className={`${btnGhostCls} px-5 py-3 text-base`}>
          Nu acum
        </button>
      </div>
      {ctl.showSteps && (
        <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm text-slate-300">
          {STEPS[ctl.platform].map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      )}
    </div>
  );
}
