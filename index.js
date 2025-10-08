// import dbConnect from "./lib/dbConnect.js";
import { Server } from "socket.io";
// import 'dotenv/config';
// dbConnect();

const io = new Server({
  cors: {
    origin: "*",
  },
});

// Maps to track room participants and hosts
const roomParticipants = new Map(); // roomId -> Set of socketIds
const socketToUser = new Map(); // socketId -> { userId, username/nickname, roomId }
const roomHosts = new Map(); // roomId -> hostSocketId

io.on("connection", (socket) => {
  console.log("New user connected", socket.id);

  // Handle authenticated user joining room directly
  socket.on("join_room", (data) => {
    const { roomId, userId, username } = data;

    socket.join(roomId);
    console.log(`User ${username} (${socket.id}) joined room: ${roomId}`);

    // Track user info
    socketToUser.set(socket.id, { userId, username, roomId });

    // Initialize room if first participant (host)
    if (!roomParticipants.has(roomId)) {
      roomParticipants.set(roomId, new Set());
      roomHosts.set(roomId, socket.id);
      console.log(`${username} is the host of room ${roomId}`);
    }

    // Add to room participants
    roomParticipants.get(roomId).add(socket.id);

    // Confirm join to user
    io.to(socket.id).emit("join_room", { roomId });

    // Notify other participants
    socket.to(roomId).emit("user_joined", {
      userId,
      username,
      socketId: socket.id
    });
  });

  // Handle guest user requesting to join
  socket.on("request_join", (data) => {
    const { roomId, userId, nickname } = data;
    console.log(`Guest ${nickname} requesting to join room ${roomId}`);

    // Get host socket ID
    const hostSocketId = roomHosts.get(roomId);

    if (!hostSocketId) {
      // No host found, room doesn't exist
      io.to(socket.id).emit("admission_response", {
        admitted: false,
        reason: "Room not found"
      });
      return;
    }

    // Store pending request info
    socketToUser.set(socket.id, { userId, nickname, roomId, pending: true });

    // Send join request to host
    io.to(hostSocketId).emit("join_request", {
      socketId: socket.id,
      userId,
      nickname,
      roomId
    });
  });

  // Host admits user
  socket.on("admit_user", (data) => {
    const { roomId, socketId } = data;

    // Verify requester is the host
    if (roomHosts.get(roomId) !== socket.id) {
      console.log("Unauthorized admit attempt");
      return;
    }

    const userInfo = socketToUser.get(socketId);
    if (!userInfo) {
      console.log("User info not found for admission");
      return;
    }

    // Get host info
    const hostInfo = socketToUser.get(socket.id);

    // Add to room
    const socketInstance = io.sockets.sockets.get(socketId);
    if (socketInstance) {
      socketInstance.join(roomId);

      // Update user status
      userInfo.pending = false;
      socketToUser.set(socketId, userInfo);

      // Add to participants
      roomParticipants.get(roomId).add(socketId);

      // Notify admitted user with host info
      io.to(socketId).emit("admission_response", {
        admitted: true,
        hostName: hostInfo?.username || "Host",
        hostSocketId: socket.id
      });

      // Notify room
      io.to(roomId).emit("user_joined", {
        userId: userInfo.userId,
        username: userInfo.nickname,
        socketId: socketId
      });

      console.log(`${userInfo.nickname} admitted to room ${roomId}`);
    }
  });

  // Host denies user
  socket.on("deny_user", (data) => {
    const { roomId, socketId, userId } = data;

    // Verify requester is the host
    if (roomHosts.get(roomId) !== socket.id) {
      console.log("Unauthorized deny attempt");
      return;
    }

    // Notify denied user
    io.to(socketId).emit("admission_response", {
      admitted: false,
      reason: "Denied by host"
    });

    // Clean up pending user info
    socketToUser.delete(socketId);

    console.log(`User ${userId} denied entry to room ${roomId}`);
  });

  // Handle chat messages
  socket.on("send_message", (data) => {
    const { roomId, message, sender } = data;
    const userInfo = socketToUser.get(socket.id);

    if (!userInfo) return;

    // Broadcast message to room
    io.to(roomId).emit("receive_message", {
      id: Date.now().toString(),
      text: message,
      sender: sender || userInfo.username || userInfo.nickname,
      timestamp: new Date(),
      socketId: socket.id
    });
  });

  // Handle WebRTC signaling
  socket.on("offer", (data) => {
    const { to, offer } = data;
    io.to(to).emit("offer", {
      from: socket.id,
      offer
    });
  });

  socket.on("answer", (data) => {
    const { to, answer } = data;
    io.to(to).emit("answer_final", {
      from: socket.id,
      answer
    });
  });

  socket.on("ice_candidate", (data) => {
    const { to, candidate } = data;
    io.to(to).emit("ice_candidate", {
      from: socket.id,
      candidate
    });
  });

  // Handle media toggles
  socket.on("toggle_video", (data) => {
    const { roomId, isVideoOn } = data;
    socket.to(roomId).emit("user_video_toggle", {
      socketId: socket.id,
      isVideoOn
    });
  });

  socket.on("toggle_audio", (data) => {
    const { roomId, isAudioOn } = data;
    socket.to(roomId).emit("user_audio_toggle", {
      socketId: socket.id,
      isAudioOn
    });
  });

  // Handle leave room
  socket.on("leave_room", (data) => {
    const { roomId } = data;
    console.log(`User ${socket.id} leaving room ${roomId}`);

    const userInfo = socketToUser.get(socket.id);
    if (userInfo && userInfo.roomId === roomId) {
      // Remove from participants
      const participants = roomParticipants.get(roomId);
      if (participants) {
        participants.delete(socket.id);

        // Notify room
        socket.to(roomId).emit("user_left", {
          socketId: socket.id,
          username: userInfo.username || userInfo.nickname
        });

        // Leave the socket room
        socket.leave(roomId);

        // If host left, transfer host or clean up room
        if (roomHosts.get(roomId) === socket.id) {
          if (participants.size > 0) {
            const newHost = Array.from(participants)[0];
            roomHosts.set(roomId, newHost);
            io.to(newHost).emit("host_transferred", { roomId });
            console.log(`Host transferred to ${newHost} in room ${roomId}`);
          } else {
            // Room empty, clean up
            roomParticipants.delete(roomId);
            roomHosts.delete(roomId);
            console.log(`Room ${roomId} closed`);
          }
        }
      }

      // Clean up user info
      socketToUser.delete(socket.id);
    }
  });

  // Handle disconnect
  socket.on("disconnect", () => {
    console.log("User disconnected", socket.id);

    const userInfo = socketToUser.get(socket.id);
    if (userInfo && userInfo.roomId) {
      const { roomId } = userInfo;

      // Remove from participants
      const participants = roomParticipants.get(roomId);
      if (participants) {
        participants.delete(socket.id);

        // Notify room
        socket.to(roomId).emit("user_left", {
          socketId: socket.id,
          username: userInfo.username || userInfo.nickname
        });

        // If host left, transfer host or clean up room
        if (roomHosts.get(roomId) === socket.id) {
          if (participants.size > 0) {
            const newHost = Array.from(participants)[0];
            roomHosts.set(roomId, newHost);
            io.to(newHost).emit("host_transferred", { roomId });
            console.log(`Host transferred to ${newHost} in room ${roomId}`);
          } else {
            // Room empty, clean up
            roomParticipants.delete(roomId);
            roomHosts.delete(roomId);
            console.log(`Room ${roomId} closed`);
          }
        }
      }
    }

    socketToUser.delete(socket.id);
  });
});

io.listen(3001);
console.log("Socket.IO server running on port 3001");