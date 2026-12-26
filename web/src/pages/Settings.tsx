import type { User } from '../api.js';
import type { InstallCtl } from '../InstallPrompt.js';
import { btnDangerCls, btnGhostCls, Card, PageTitle } from '../ui.js';
import { Crons } from './Crons.js';
import { Users } from './Users.js';

export function Settings(props: { user: User; install: InstallCtl; onLogout: () => void }) {
  return (
    <div className="space-y-5">
      <PageTitle title="Setări" />
      <Card title="Cont">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="flex-1">
            {props.user.username} <span className="text-slate-500">({props.user.role})</span>
          </span>
          {!props.install.standalone && !props.install.visible && (
            <button className={btnGhostCls} onClick={props.install.open}>
              Instalează aplicația
            </button>
          )}
          <button className={btnDangerCls} onClick={props.onLogout}>
            Ieși din cont
          </button>
        </div>
      </Card>
      {props.user.role === 'admin' && <Users currentUser={props.user} />}
      <Crons />
    </div>
  );
}
