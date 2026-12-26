import { modernHandler } from './lib/lambda-compat.mjs';

const handler = async () => ({
  statusCode: 410,
  headers: { 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: 'This endpoint was retired' }),
});

export default modernHandler(handler);
