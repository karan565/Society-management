import { USER_ROLES } from 'common/constants';

const storedSocietyKey = (userId) => `society-management:active-society:${userId}`;
const canPersist = (user) => user?.role === USER_ROLES.SUPER_ADMIN && typeof window !== 'undefined';

/** Super Admins remember which society they last worked in. */
export function getStoredSocietyId(user) {
  if (!canPersist(user)) return null;
  try {
    return window.localStorage.getItem(storedSocietyKey(user.id));
  } catch (error) {
    console.warn('Could not restore the selected society from local storage:', error);
    return null;
  }
}

export function storeSocietyId(user, societyId) {
  if (!canPersist(user)) return;
  try {
    const key = storedSocietyKey(user.id);
    if (societyId) window.localStorage.setItem(key, societyId);
    else window.localStorage.removeItem(key);
  } catch (error) {
    console.warn('Could not save the selected society to local storage:', error);
  }
}
