import { useCallback, useEffect, useState } from 'react';
import { api, type User } from '../api.js';
import { btnCls, btnDangerCls, Card, ErrorBox, Field, inputCls } from '../ui.js';

export function Users(props: { currentUser: User }) {
  const [users, setUsers] = useState<User[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');

  const load = useCallback(async () => {
    try {
      const res = await api.users();
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setError(null);
    try {
      await api.createUser({ username, password, role });
      setUsername('');
      setPassword('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-6">
      <ErrorBox error={error} />
      <Card title="Utilizatori">
        <div className="space-y-2">
          {users.map((u) => (
            <div key={u.id} className="flex items-center gap-3 rounded-lg border border-edge bg-panel2 px-3 py-2 text-sm">
              <span className="font-medium">{u.username}</span>
              <span className="text-slate-500">{u.role}</span>
              {u.id === props.currentUser.id && <span className="text-xs text-slate-500">(tu)</span>}
              {u.id !== props.currentUser.id && (
                <button
                  className={`${btnDangerCls} ml-auto`}
                  onClick={async () => {
                    await api.deleteUser(u.id);
                    await load();
                  }}
                >
                  Șterge
                </button>
              )}
            </div>
          ))}
        </div>
      </Card>
      <Card title="Utilizator nou">
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Utilizator">
            <input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} />
          </Field>
          <Field label="Parolă (min. 8)">
            <input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Field label="Rol">
            <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'viewer')}>
              <option value="viewer">viewer (doar vizualizare)</option>
              <option value="admin">admin (control complet)</option>
            </select>
          </Field>
          <div className="flex items-end">
            <button className={btnCls} onClick={() => void create()}>Adaugă</button>
          </div>
        </div>
      </Card>
    </div>
  );
}
