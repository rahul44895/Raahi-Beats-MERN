const config = require("../config");
const JWT = require("jsonwebtoken");
const UserSchema = require("../models/UserSchema");
const { unauthorized, forbidden } = require("../errors/AppError");
const asyncHandler = require("./asyncHandler");
const JWT_SECRET_KEY = config.jwt.secret;

const decodeToken = (req, res, next) => {
  const token = req.cookies.token;

  if (!token)
    return res.status(401).json({ error: "Access Denied: No Token Provided" });
  let user;
  try {
    user = JWT.verify(token, JWT_SECRET_KEY);
  } catch (err) {
    return res.status(401).json({ error: "Invalid Token" });
  }
  req.user = user.userID;
  next();
};

const optionalAuth = async (req, res, next) => {
  req.optionalUser = null;
  const token = req.cookies?.token ?? req.body?.userToken;

  if (!token) return next();
  try {
    const { userID } = JWT.verify(token, JWT_SECRET_KEY);
    req.optionalUser = await UserSchema.findById(userID).lean();
    next();
  } catch (err) {
    if (err instanceof JWT.JsonWebTokenError) return next(); // also covers TokenExpiredError
    next(err); // DB errors etc. still reach errorHandler
  }
};

// Use after decodeToken: requireRole("admin"). Reads the role from the database,
// so promoting or demoting a user takes effect without them logging in again.
const requireRole = (role) => {
  if (!role) throw new Error("requireRole(role): a role is required");
  return asyncHandler(async (req, res, next) => {
    const userId = req.user;

    const user = await UserSchema.findById(userId, { role: 1 }).lean();
    if (!user) throw unauthorized("Please log in again.");
    if (user.role !== role)
      throw forbidden("You don't have access to this resource.");

    next();
  });
};

module.exports = { decodeToken, optionalAuth, requireRole };
