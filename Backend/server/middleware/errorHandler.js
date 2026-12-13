import multer from "multer";

// Express 5 sends errors from async handlers here, so controllers need no try/catch
export function errorHandler(err, req, res, next) {
  const status = err instanceof multer.MulterError ? 413 : err.status || 500;
  if (status >= 500) console.error(err);
  if (res.headersSent) return res.end();
  res.status(status).json({
    success: false,
    message: status >= 500 ? "Something went wrong" : err.message,
  });
}
