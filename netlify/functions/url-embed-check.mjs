// Arbitrary URLs are tested in the browser, never fetched by GlitchRealm servers.
export default async () => Response.json({ embeddable: null }, {
  status: 410,
  headers: { 'cache-control': 'no-store' },
});
