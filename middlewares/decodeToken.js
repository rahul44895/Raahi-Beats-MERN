const config = require("../config");
const JWT = require("jsonwebtoken");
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

module.exports = decodeToken;
