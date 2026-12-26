export default async () => Response.json({ error: 'This endpoint was retired' }, { status: 410 });

export const config = { path: '/api/ai/chat', method: ['POST'] };
