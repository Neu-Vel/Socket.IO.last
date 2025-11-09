export interface User {
  username: string;
  room: string;
  isAdmin: boolean;
  isMuted: boolean;
  muteExpires?: Date;
  socketId: string;
}

export interface Room {
  name: string;
  password: string | null;
  creatorId: string;
  users: Set<string>;
  createdAt: Date;
}

export interface Message {
  username: string;
  content: string;
  time: string;
  isPrivate?: boolean;
  isError?: boolean;
  isSystem?: boolean;
}

export interface Notification {
  type: 'join' | 'leave' | 'kick' | 'system' | 'mute' | 'unmute';
  text: string;
  time: string;
}

export interface JoinRoomData {
  username: string;
  roomName: string;
  password?: string;
}

export interface PrivateMessageData {
  recipientName: string;
  content: string;
}

export interface MuteUserData {
  username: string;
  duration: number;
}