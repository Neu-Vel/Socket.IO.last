import express from 'express';
import { createServer } from 'http';
import { Server, Socket } from 'socket.io';
import path from 'path';
import { 
  User, 
  Room, 
  JoinRoomData, 
  PrivateMessageData, 
  MuteUserData 
} from './types';

const app = express();
const server = createServer(app);
const io = new Server(server);

const users: Map<string, User> = new Map();
const rooms: Map<string, Room> = new Map();

const BANNED_WORDS = ['спам', 'оскорбление', 'реклама', ' scam', 'fraud'];

function containsBannedWords(text: string): boolean {
  const lowerText = text.toLowerCase();
  return BANNED_WORDS.some(word => lowerText.includes(word));
}

function filterMessage(content: string): string {
  let filtered = content;
  BANNED_WORDS.forEach(word => {
    const regex = new RegExp(word, 'gi');
    filtered = filtered.replace(regex, '*'.repeat(word.length));
  });
  return filtered;
}

function isUserMuted(user: User): boolean {
  if (!user.isMuted) return false;
  if (user.muteExpires && new Date() > user.muteExpires) {
    user.isMuted = false;
    user.muteExpires = undefined;
    return false;
  }
  return true;
}

function updateRoomUsers(roomName: string): void {
  const room = rooms.get(roomName);
  if (!room) return;

  const userList = Array.from(room.users)
    .map(socketId => users.get(socketId))
    .filter((user): user is User => user !== undefined)
    .map(user => ({
      username: user.username,
      isAdmin: user.isAdmin,
      isMuted: isUserMuted(user)
    }));

  io.to(roomName).emit('roomUsers', userList);
}

function sendNotification(roomName: string, type: any, text: string): void {
  const timestamp = new Date().toLocaleTimeString();
  io.to(roomName).emit('notification', { type, text, time: timestamp });
}

function cleanupRoom(roomName: string): void {
  const room = rooms.get(roomName);
  if (room && room.users.size === 0) {
    rooms.delete(roomName);
    sendNotification(roomName, 'system', `Комната '${roomName}' была удалена.`);
  }
}

app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

io.on('connection', (socket: Socket) => {
  
  socket.on('joinRoom', (data: JoinRoomData) => {
    const { username, roomName, password } = data;
    const trimmedRoomName = roomName.trim();
    const trimmedUsername = username.trim();

    if (!trimmedRoomName || !trimmedUsername) {
      socket.emit('message', {
        username: 'Система',
        content: 'Ошибка: Имя пользователя и название комнаты обязательны.',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const existingRoom = rooms.get(trimmedRoomName);
    if (existingRoom && existingRoom.password) {
      if (password !== existingRoom.password) {
        socket.emit('message', {
          username: 'Система',
          content: 'Ошибка: Неверный пароль комнаты.',
          time: new Date().toLocaleTimeString(),
          isError: true
        });
        return;
      }
    }

    const oldUser = users.get(socket.id);
    if (oldUser) {
      socket.leave(oldUser.room);
      sendNotification(oldUser.room, 'leave', `${oldUser.username} покинул комнату.`);
      users.delete(socket.id);
      
      const oldRoom = rooms.get(oldUser.room);
      if (oldRoom) {
        oldRoom.users.delete(socket.id);
        cleanupRoom(oldUser.room);
      }
      updateRoomUsers(oldUser.room);
    }

    socket.join(trimmedRoomName);

    let isAdmin = false;
    let room = rooms.get(trimmedRoomName);

    if (!room) {
      room = {
        name: trimmedRoomName,
        password: password || null,
        creatorId: socket.id,
        users: new Set([socket.id]),
        createdAt: new Date()
      };
      rooms.set(trimmedRoomName, room);
      isAdmin = true;
      sendNotification(trimmedRoomName, 'system', `Комната '${trimmedRoomName}' создана!`);
    } else {
      room.users.add(socket.id);
      isAdmin = room.creatorId === socket.id;
    }

    const user: User = {
      username: trimmedUsername,
      room: trimmedRoomName,
      isAdmin,
      isMuted: false,
      socketId: socket.id
    };
    users.set(socket.id, user);

    socket.to(trimmedRoomName).emit('notification', {
      type: 'join',
      text: `${trimmedUsername} присоединился к комнате.`,
      time: new Date().toLocaleTimeString()
    });

    socket.emit('message', {
      username: 'Система',
      content: `Добро пожаловать в '${trimmedRoomName}'! Вы ${isAdmin ? 'являетесь модератором.' : 'участник.'}`,
      time: new Date().toLocaleTimeString(),
      isSystem: true
    });

    updateRoomUsers(trimmedRoomName);
  });

  socket.on('sendMessage', (content: string) => {
    const user = users.get(socket.id);
    if (!user) return;

    if (isUserMuted(user)) {
      socket.emit('message', {
        username: 'Система',
        content: 'Вы не можете отправлять сообщения (заглушены).',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    if (containsBannedWords(content)) {
      socket.emit('message', {
        username: 'Система',
        content: 'Сообщение содержит запрещенные слова и было заблокировано.',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const filteredContent = filterMessage(content);
    const timestamp = new Date().toLocaleTimeString();

    io.to(user.room).emit('message', {
      username: user.username,
      content: filteredContent,
      time: timestamp
    });
  });

  socket.on('privateMessage', (data: PrivateMessageData) => {
    const sender = users.get(socket.id);
    if (!sender) return;

    if (isUserMuted(sender)) {
      socket.emit('message', {
        username: 'Система',
        content: 'Вы не можете отправлять сообщения (заглушены).',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const targetUserEntry = Array.from(users.entries()).find(
      ([id, user]) => user.room === sender.room && user.username === data.recipientName
    );

    if (targetUserEntry) {
      const [recipientSocketId, recipientUser] = targetUserEntry;
      const timestamp = new Date().toLocaleTimeString();

      const filteredContent = filterMessage(data.content);

      io.to(recipientSocketId).emit('message', {
        username: sender.username,
        content: `(Личное от ${sender.username}): ${filteredContent}`,
        time: timestamp,
        isPrivate: true
      });

      if (recipientSocketId !== socket.id) {
        socket.emit('message', {
          username: sender.username,
          content: `(Личное для ${data.recipientName}): ${filteredContent}`,
          time: timestamp,
          isPrivate: true
        });
      }
    } else {
      socket.emit('message', {
        username: 'Система',
        content: `Ошибка: Пользователь '${data.recipientName}' не найден.`,
        time: new Date().toLocaleTimeString(),
        isError: true
      });
    }
  });

  socket.on('muteUser', (data: MuteUserData) => {
    const admin = users.get(socket.id);
    if (!admin || !admin.isAdmin) {
      socket.emit('message', {
        username: 'Система',
        content: 'Ошибка: Недостаточно прав.',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const targetUserEntry = Array.from(users.entries()).find(
      ([id, user]) => user.room === admin.room && user.username === data.username
    );

    if (targetUserEntry) {
      const [targetSocketId, targetUser] = targetUserEntry;
      
      if (targetUser.isAdmin) {
        socket.emit('message', {
          username: 'Система',
          content: 'Ошибка: Нельзя заглушить модератора.',
          time: new Date().toLocaleTimeString(),
          isError: true
        });
        return;
      }

      targetUser.isMuted = true;
      targetUser.muteExpires = new Date(Date.now() + data.duration * 60000);

      sendNotification(admin.room, 'mute', 
        `${targetUser.username} заглушен на ${data.duration} минут.`);

      io.to(targetSocketId).emit('message', {
        username: 'Система',
        content: `Вы заглушены на ${data.duration} минут.`,
        time: new Date().toLocaleTimeString(),
        isError: true
      });

      updateRoomUsers(admin.room);
    } else {
      socket.emit('message', {
        username: 'Система',
        content: `Ошибка: Пользователь '${data.username}' не найден.`,
        time: new Date().toLocaleTimeString(),
        isError: true
      });
    }
  });

  socket.on('unmuteUser', (username: string) => {
    const admin = users.get(socket.id);
    if (!admin || !admin.isAdmin) {
      socket.emit('message', {
        username: 'Система',
        content: 'Ошибка: Недостаточно прав.',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const targetUser = Array.from(users.values()).find(
      user => user.room === admin.room && user.username === username
    );

    if (targetUser) {
      targetUser.isMuted = false;
      targetUser.muteExpires = undefined;

      sendNotification(admin.room, 'unmute', `${username} разглушен.`);
      updateRoomUsers(admin.room);
    }
  });

  socket.on('kickUser', (username: string) => {
    const admin = users.get(socket.id);
    if (!admin || !admin.isAdmin) {
      socket.emit('message', {
        username: 'Система',
        content: 'Ошибка: Недостаточно прав.',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const targetUserEntry = Array.from(users.entries()).find(
      ([id, user]) => user.room === admin.room && user.username === username
    );

    if (targetUserEntry) {
      const [targetSocketId, targetUser] = targetUserEntry;
      
      if (targetUser.isAdmin) {
        socket.emit('message', {
          username: 'Система',
          content: 'Ошибка: Нельзя удалить модератора.',
          time: new Date().toLocaleTimeString(),
          isError: true
        });
        return;
      }

      const targetSocket = io.sockets.sockets.get(targetSocketId);
      if (targetSocket) {
        targetSocket.leave(admin.room);
        users.delete(targetSocketId);
        
        const room = rooms.get(admin.room);
        if (room) {
          room.users.delete(targetSocketId);
        }

        targetSocket.emit('kicked', `Вы были удалены из комнаты '${admin.room}'.`);
        sendNotification(admin.room, 'kick', `${username} удален из комнаты.`);
        
        cleanupRoom(admin.room);
        updateRoomUsers(admin.room);
      }
    }
  });

  socket.on('changePassword', (newPassword: string) => {
    const admin = users.get(socket.id);
    if (!admin || !admin.isAdmin) {
      socket.emit('message', {
        username: 'Система',
        content: 'Ошибка: Недостаточно прав.',
        time: new Date().toLocaleTimeString(),
        isError: true
      });
      return;
    }

    const room = rooms.get(admin.room);
    if (room) {
      room.password = newPassword || null;
      sendNotification(admin.room, 'system', 
        `Пароль комнаты ${newPassword ? 'обновлен' : 'удален'}.`);
    }
  });

  socket.on('leaveRoom', () => {
    const user = users.get(socket.id);
    if (user) {
      socket.leave(user.room);
      sendNotification(user.room, 'leave', `${user.username} покинул комнату.`);
      users.delete(socket.id);
      
      const room = rooms.get(user.room);
      if (room) {
        room.users.delete(socket.id);
        cleanupRoom(user.room);
      }
      updateRoomUsers(user.room);
    }
  });

  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    if (user) {
      socket.leave(user.room);
      sendNotification(user.room, 'leave', `${user.username} отключился.`);
      users.delete(socket.id);
      
      const room = rooms.get(user.room);
      if (room) {
        room.users.delete(socket.id);
        cleanupRoom(user.room);
      }
      updateRoomUsers(user.room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});