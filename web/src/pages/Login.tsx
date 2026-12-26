import { useState } from 'react';
import { api } from '../api.js';
import { btnCls, Card, ErrorBox, Field, inputCls } from '../ui.js';

export function Login(props: { setupNeeded: boolean; onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (props.setupNeeded) {
        await api.setup(username, password);
      } else {
        await api.login(username, password);
      }
      props.onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto mt-24 max-w-sm px-4">
      <div className="mb-6 text-center">
        <div className="text-3xl font-bold">
          Home <span className="text-accent">Hub</span>
        </div>
        <div className="mt-1 text-sm text-slate-400">
          {props.setupNeeded ? 'Configurare inițială — creează contul de administrator' : 'Autentificare'}
        </div>
      </div>
      <Card>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Utilizator">
            <input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} required autoFocus />
          </Field>
          <Field label="Parolă">
            <input
              className={inputCls}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={props.setupNeeded ? 8 : 1}
            />
          </Field>
          <ErrorBox error={error} />
          <button className={`${btnCls} w-full`} disabled={busy}>
            {busy ? 'Se procesează…' : props.setupNeeded ? 'Creează contul și intră' : 'Intră'}
          </button>
        </form>
      </Card>
    </div>
  );
}
