const config = require("../config");
const JWT = require("jsonwebtoken");
const UserSchema = require("../models/UserSchema");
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

module.exports = { decodeToken, optionalAuth };
