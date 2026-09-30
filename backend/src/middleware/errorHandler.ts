import { Request, Response, NextFunction } from 'express';

export const errorHandler = (err: any, _req: Request, res: Response, _next: NextFunction): void => {
  // Malformed JSON body or oversized payload from express.json()
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body is not valid JSON.' });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request is too large.' });
    return;
  }
  if (err?.message === 'Not allowed by CORS') {
    res.status(403).json({ error: 'Origin not allowed.' });
    return;
  }
  if (err?.name === 'MulterError') {
    res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 5 MB).' : err.message });
    return;
  }

  console.error('Error:', err?.message);
  console.error('Stack:', err?.stack);

  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? err?.message : undefined,
  });
};
