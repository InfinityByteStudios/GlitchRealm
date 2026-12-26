exports.handler = async () => ({
  statusCode: 410,
  headers: { 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: 'This endpoint was retired' }),
});
