// One error type for the whole app, so every failure reaches the browser as the same JSON shape:
// { "error": { "code": "...", "message": "..." } }
class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (message) => new AppError(400, 'VALIDATION', message);
const notFound = (message = 'Not found.') => new AppError(404, 'NOT_FOUND', message);
const forbidden = (message = 'Your role cannot do this.') => new AppError(403, 'FORBIDDEN', message);
const conflict = (message) => new AppError(409, 'CONFLICT', message);

module.exports = { AppError, badRequest, notFound, forbidden, conflict };
