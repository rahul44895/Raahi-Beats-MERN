const { Server } = require("socket.io");
const JWT = require("jsonwebtoken");
const UserSchema = require("../models/UserSchema");
const ChatSchema = require("../models/ChatSchema");
const { randomUUID: uuid } = require("crypto");
const config = require("../config");

const chatWebsocket = (server) => {
  const io = new Server(server, {
    cors: {
      origin: config.cors.origin,
      methods: ["GET", "POST"],
      credentials: config.cors.credentials,
    },
  });

  const chatNameSpace = io.of("/api/chatnamespace");
  chatNameSpace.on("connection", (socket) => {
    // REGISTRATION
    socket.on("register", async (msg) => {
      const { token } = msg;
      if (!token) {
        return chatNameSpace.to(socket.id).emit("registerResponse", {
          sucess: false,
          error: "Login is required.",
        });
      }
      const decodedToken = JWT.verify(token, config.jwt.secret)?.userID;
      const existingUser = await UserSchema.findById(decodedToken);
      if (!existingUser) {
        return chatNameSpace.to(socket.id).emit("registerResponse", {
          success: false,
          error: "User not found.",
        });
      }
      const contact = await ChatSchema.findOne({
        email: existingUser.email,
      });
      if (!contact) {
        const newContact = new ChatSchema({
          email: existingUser.email,
          socketID: socket.id,
          user: decodedToken,
        });
        await newContact.save();
      } else {
        contact.socketID = socket.id;
        await contact.save();
      }
      chatNameSpace.to(socket.id).emit("registerResponse", {
        success: true,
        message: "Registered...",
      });
    });

    //   CHATTING
    socket.on("private-message", async (data) => {
      const senderEmail = await ChatSchema.findOne({ socketID: socket.id });
      if (!senderEmail || !senderEmail.email) {
        return chatNameSpace.to(socket.id).emit("registerResponse", {
          success: false,
          message: "Please, check if you're logged in.",
        });
      }
      let contact = await ChatSchema.findOne({ email: data.receiverEmail });
      if (!contact) {
        contact = new ChatSchema({
          email: data.receiverEmail,
          messages: [
            {
              senderEmail: senderEmail.email,
              receiverEmail: data.receiverEmail,
              message: data.message,
            },
          ],
        });
        await contact.save();
      } else {
        if (!contact.user) {
          const existingUser = await UserSchema.findOne({
            email: contact.email,
          });
          if (existingUser) contact.user = existingUser._id;
        }
        contact.messages = [
          ...contact.messages,
          {
            senderEmail: senderEmail.email,
            receiverEmail: data.receiverEmail,
            message: data.message,
          },
        ];
        contact.save();
      }

      let sender = await ChatSchema.findOne({ email: senderEmail.email });
      if (!sender) {
        sender = new ChatSchema({
          email: senderEmail.email,
          messages: [
            {
              senderEmail: senderEmail.email,
              receiverEmail: data.receiverEmail,
              message: data.message,
            },
          ],
        });
        await sender.save();
      } else {
        sender.messages = [
          ...sender.messages,
          {
            senderEmail: senderEmail.email,
            receiverEmail: data.receiverEmail,
            message: data.message,
          },
        ];
        await sender.save();
      }

      // if (!contact.socketID) {
      //   chatNameSpace.to(socket.id).emit("registerResponse", {
      //     success: true,
      //     message: "Message not delivered or user is Offline.",
      //   });
      // }
      chatNameSpace.to(contact.socketID).emit("server-message", {
        senderEmail: senderEmail.email,
        receiverEmail: data.receiverEmail,
        message: data.message,
        _id: uuid(),
        timestamp: Date.now(),
      });
      chatNameSpace.to(socket.id).emit("private-message-response", {
        senderEmail: senderEmail.email,
        receiverEmail: data.receiverEmail,
        message: data.message,
        _id: uuid(),
        timestamp: Date.now(),
      });
    });
  });

  return io;
};
module.exports = chatWebsocket;
