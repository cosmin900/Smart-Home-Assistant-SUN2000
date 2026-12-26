/**
 * Standalone fake SUN2000 for local development:
 *   npm run fake-inverter   (listens on 127.0.0.1:16607)
 * Then point the hub at it: HUAWEI_HOST=127.0.0.1 HUAWEI_PORT=16607 npm run dev
 */
import { createFakeInverter } from '../tests/simulator.js';

const fake = await createFakeInverter({}, 16607);
console.log(`fake SUN2000 listening on 127.0.0.1:${fake.port} (sunny midday scenario)`);
console.log('Ctrl+C to stop.');
