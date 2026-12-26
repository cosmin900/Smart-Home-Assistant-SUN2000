# Home Hub

Hub de casă construit de la zero (fără Home Assistant, fără HACS):
date live de la dispozitive, motor de reguli cu acțiuni, utilizatori cu
login, joburi programate — totul local, într-un singur container.

## Ce știe acum

- **Conector Huawei Modbus** — invertor SUN2000 prin LAN (Modbus/TCP :6607,
  slave 0, Local O&M activ): producție, consum casă, putere rețea (import/export),
  surplus solar, producții zilnice/totale, temperatură, status, erori.
  Citire disciplinată: connect → așteaptă → citește → deconectează
  (invertorul acceptă o singură sesiune Modbus; ținută deschisă, blochează
  raportarea FusionSolar).
- **Conector Shelly** (Gen2 RPC + Gen1 fallback) — citire + control releu,
  clasa de actuator pentru centrala electrică (prin contactor).
- **Motor de reguli** — condiții combinate (toate / oricare, grupuri),
  comparații între valori de la dispozitive diferite, ferestre orare și cron;
  acțiuni „atunci” și „altfel” (pornește / oprește la loc), marjă
  (histerezis), durată minimă, oprire de siguranță când dispar datele de la
  senzor. Siguranțe: mod test (dry-run), cooldown, max/zi, date proaspete,
  jurnal complet.
- **Acces per conector**: doar citire vs control. Regulile pot comanda
  doar conectorii cu acces de control (validat la salvare).
- **Login** cu utilizatori și roluri (admin / viewer), parole argon2id,
  sesiuni httpOnly, throttling la login.
- **Date live** prin WebSocket; istoric brut 14 zile + agregate orare 400 zile
  (joburi cron vizibile în pagina Setări).
- **WebUI** (React, telefon și desktop): Acasă (temperaturi pe camere, energie,
  comenzi rapide), Grafice (oră și valoare la atingere, min / max / medie,
  tabel și CSV), Reguli (modele gata făcute, mod Simplu și Avansat),
  Dispozitive (formulare pe tip, redenumire senzori), Jurnal, Setări.

## Prize Gosund / Tuya

Conectorul `tuya` vorbește cu priza direct în rețeaua locală (protocoale 3.1,
3.3, 3.4, 3.5, detectate automat): pornit / oprit și, la prizele cu contor,
putere, curent și tensiune. Pentru fiecare priză sunt necesare:

- **Adresa IP** — din router; fixeaz-o (rezervare DHCP) ca să nu se schimbe.
- **Device ID** și **Local Key** — de la Tuya, o singură dată:
  1. Cont pe [iot.tuya.com](https://iot.tuya.com) → **Cloud** → creează un
     proiect (Smart Home; data center-ul regiunii contului, pentru România
     de regulă *Central Europe*).
  2. În proiect → **Devices → Link App Account → Add App Account** și scanează
     codul QR din aplicația Tuya Smart / Smart Life (secțiunea „Me”).
  3. Notează **Device ID** din lista de dispozitive.
  4. **Cloud → API Explorer → Device Management → Query Device Details** →
     câmpul `local_key`.

Cheia se schimbă dacă scoți priza din aplicație și o adaugi din nou. Dacă
priza nu răspunde deși IP-ul e corect, închide aplicația de pe telefon:
prizele acceptă foarte puține conexiuni locale simultane. Meniurile
platformei Tuya se mai schimbă; dacă apare „permission deny”, verifică pasul 2
și că serviciul *IoT Core* e activ pe proiect.

## Reguli pe scurt

1. **Reguli → + Regulă nouă** și alege un model: *Termostat*, *Folosește
   surplusul solar*, *Program orar* sau *Regulă goală*.
2. Regula nouă pornește în **mod test**: vezi în Jurnal ce ar fi făcut, apoi
   apasă **Treci pe real**.
3. Ca să poată fi comandat, un dispozitiv trebuie să aibă bifat
   **Permite comenzi**.

## Rulare locală (dev)

```bash
npm install
npm run fake-inverter   # invertor simulat pe 127.0.0.1:16607 (scenariu de prânz)
HUAWEI_HOST=127.0.0.1 HUAWEI_PORT=16607 npm run dev
# WebUI: http://localhost:8787  (primul acces = ecran de setup admin)
```

## Rulare pe Windows (test cu invertorul real)

```bat
start.bat    :: pornește hub-ul (fereastră minimizată, log în hub.log)
```
sau manual: `npm install` (o singură dată), `npm run build`,
`cd web && npm install && npm run build`, apoi `node dist/index.js`.
Deschide http://localhost:8787 — primul acces creează contul de admin.

Oprire: închide procesul node (Task Manager) sau `stop.bat`.

## Producție (TrueNAS)

Dockerfile + docker-compose.yml sunt pregătite: un container,
`network_mode: host`, volum `/data` pe dataset, variabilele din
`.env.example`. Pe TrueNAS: Apps → Custom App cu imaginea construită
din acest repo.

## Configurare (.env)

Vezi `.env.example`. Important: `METER_SIGN` calibrează convenția de semn
a contorului de rețea (+1 = pozitiv la import). Se verifică ziua, cu
producție: dacă la export valoarea `grid_power_w` apare pozitivă,
pune `METER_SIGN=-1` în config-ul conectorului (sau în .env la seed).

## Teste

```bash
npm test         # registre (date reale capturate), motor reguli,
                 # conectori contra simulator/mock, API cap-coadă
npm run typecheck
```

## Structură

- `src/modbus/` — client Modbus/TCP propriu + harta de registre Huawei verificată live
- `src/connectors/` — drivere (huawei, shelly, tuya, lg-webos, truenas, govee-cloud, xiaomi-mqtt) + manager (pollere, backoff, sănătate)
- `src/rules/` — schema (zod) + motorul de reguli
- `src/api.ts`, `src/app.ts` — REST + WebSocket + seed + scheduler
- `web/` — interfața React (build în `dist-web/`, servită de backend)
