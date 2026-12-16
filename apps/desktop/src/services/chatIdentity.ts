import defaultAvatar from '../assets/default_avatar.jpg';

export let USER_CHAT_AVATAR = defaultAvatar;

/** Own the user-facing chat identity outside the Clutch transport store. */
export function setUserChatAvatar(avatar: string): void {
  USER_CHAT_AVATAR = avatar || defaultAvatar;
}
