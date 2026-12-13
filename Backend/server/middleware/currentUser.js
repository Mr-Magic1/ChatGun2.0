// Temporary. When you add auth, only this file changes: verify the token and set req.userId.
export function currentUser(req, res, next) {
  req.userId = "demo-user";
  next();
}
