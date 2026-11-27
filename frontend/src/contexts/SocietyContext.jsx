import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import PropTypes from 'prop-types';
import { ADMIN_ROLES, USER_ROLES } from 'common/constants';
import { apiRequest, refreshSession, setAccessToken, withApiActivity } from 'api/client';
import { createWorkspaceActions } from './society/actions';
import { getStoredSocietyId, storeSocietyId } from './society/storage';
import { emptyWorkspace, fetchWorkspace } from './society/workspace';

const SocietyContext = createContext(null);

export function SocietyProvider({ children }) {
  const [workspace, setWorkspace] = useState(emptyWorkspace);
  const [currentUser, setCurrentUser] = useState(null);
  const [activeSocietyId, setActiveSocietyId] = useState(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [isWorkspaceLoading, setIsWorkspaceLoading] = useState(false);
  const [initializationError, setInitializationError] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');

  const clearSession = useCallback(() => {
    setAccessToken(null);
    setCurrentUser(null);
    setActiveSocietyId(null);
    setWorkspace(emptyWorkspace());
    setWorkspaceError('');
  }, []);

  /** API request that signs the user out when the session can no longer be refreshed. */
  const request = useCallback(
    async (path, options = {}) => {
      try {
        return await apiRequest(path, options);
      } catch (error) {
        if (error.status === 401 && options.auth !== false) clearSession();
        throw error;
      }
    },
    [clearSession]
  );

  const loadWorkspace = useCallback(
    async (user, preferredSocietyId = null, loadingMessage = 'Loading your society workspace…') => {
      if (!user) return;
      setIsWorkspaceLoading(true);
      setWorkspaceError('');

      try {
        const { workspace: nextWorkspace, selectedSocietyId } = await fetchWorkspace(
          user,
          preferredSocietyId,
          (path, options = {}) => request(path, { ...options, ...(loadingMessage === null ? { silent: true } : { loadingMessage }) })
        );
        setWorkspace(nextWorkspace);
        setActiveSocietyId(selectedSocietyId);
        storeSocietyId(user, selectedSocietyId);
      } catch (error) {
        if (error.status !== 401) setWorkspaceError(error.message);
        throw error;
      } finally {
        setIsWorkspaceLoading(false);
      }
    },
    [request]
  );

  const runWorkspaceMutation = useCallback(
    (loadingMessage, mutation) =>
      withApiActivity(loadingMessage, async () => {
        const result = await mutation();
        await loadWorkspace(currentUser, activeSocietyId, loadingMessage);
        return result;
      }),
    [activeSocietyId, currentUser, loadWorkspace]
  );

  const initialize = useCallback(async () => {
    setIsInitializing(true);
    setInitializationError('');
    try {
      await withApiActivity('Checking your Session…', async () => {
        const session = await refreshSession('Checking your session…');
        await loadWorkspace(session.user, getStoredSocietyId(session.user), 'Checking your session…');
        setCurrentUser(session.user);
      });
    } catch (error) {
      clearSession();
      if (error.status !== 401) setInitializationError(error.message);
    } finally {
      setIsInitializing(false);
    }
  }, [clearSession, loadWorkspace]);

  useEffect(() => {
    void initialize();
  }, [initialize]);

  const refreshWorkspace = useCallback(async (options) => {
    const silent = options?.silent === true; // may also be called with a click event
    try {
      if (!currentUser) return await initialize();
      if (silent) {
        await loadWorkspace(currentUser, activeSocietyId, null);
        return;
      }
      await withApiActivity('Refreshing your Society Data…', () =>
        loadWorkspace(currentUser, activeSocietyId, 'Refreshing your Society Data…')
      );
    } catch {
      return;
    }
  }, [activeSocietyId, currentUser, initialize, loadWorkspace]);

  // O(1) member lookups for views (instead of `users.find(...)` inside render loops and sort comparators).
  const usersById = useMemo(() => new Map(workspace.users.map((user) => [user.id, user])), [workspace.users]);

  // Mutations only change when the active society / user changes.
  const actions = useMemo(
    () => createWorkspaceActions({ request, runWorkspaceMutation, societyId: activeSocietyId }),
    [activeSocietyId, request, runWorkspaceMutation]
  );

  const value = useMemo(
    () => ({
      ...workspace,
      ...actions,
      usersById,
      currentUser,
      activeSocietyId,
      isInitializing,
      isWorkspaceLoading,
      initializationError,
      workspaceError,
      refreshWorkspace,
      retryInitialization: initialize,
      async login(email, password) {
        setInitializationError('');
        await withApiActivity('Signing you in…', async () => {
          const result = await apiRequest('/auth/login', {
            method: 'POST',
            body: { email: email.trim().toLowerCase(), password },
            auth: false,
            loadingMessage: 'Signing you in…'
          });
          setAccessToken(result.accessToken);
          try {
            await loadWorkspace(result.user, getStoredSocietyId(result.user), 'Signing you in…');
            setCurrentUser(result.user);
          } catch (error) {
            setAccessToken(null);
            throw error;
          }
        });
      },
      async logout() {
        let logoutError;
        try {
          await withApiActivity('Signing you out…', () =>
            apiRequest('/auth/logout', { method: 'POST', auth: false, loadingMessage: 'Signing you out…' })
          );
        } catch (error) {
          logoutError = error;
        } finally {
          clearSession();
        }
        if (logoutError) throw logoutError;
      },
      async selectSociety(societyId, actor) {
        if (actor?.role !== USER_ROLES.SUPER_ADMIN) throw new Error('Only the Super Admin can switch societies.');
        const society = workspace.societies.find((item) => item.id === societyId);
        if (!society || society.isActive === false) throw new Error('The selected society is not available.');
        await withApiActivity('Switching Society Workspace…', () =>
          loadWorkspace(currentUser, societyId, 'Switching Society Workspace…')
        );
      },
      async createSociety({ name, address, maintenanceAmount, chairmanName, chairmanEmail, chairmanPassword }) {
        return withApiActivity('Creating Society…', async () => {
          const result = await request('/societies', {
            method: 'POST',
            body: { name, address, maintenanceAmount, chairmanName, chairmanEmail, chairmanPassword },
            loadingMessage: 'Creating Society…'
          });
          await loadWorkspace(currentUser, result.society.id, 'Creating Society…');
          return result.society;
        });
      },
      async changePassword(currentPassword, newPassword) {
        const result = await request('/auth/change-password', {
          method: 'POST',
          body: { currentPassword, newPassword },
          loadingMessage: 'Updating your password…'
        });
        clearSession();
        return result;
      },
      isAdmin: Boolean(currentUser && ADMIN_ROLES.includes(currentUser.role))
    }),
    [
      actions,
      clearSession,
      currentUser,
      activeSocietyId,
      initialize,
      initializationError,
      isInitializing,
      isWorkspaceLoading,
      loadWorkspace,
      refreshWorkspace,
      request,
      usersById,
      workspace,
      workspaceError
    ]
  );

  return <SocietyContext.Provider value={value}>{children}</SocietyContext.Provider>;
}

SocietyProvider.propTypes = { children: PropTypes.node };

export function useSociety() {
  const context = useContext(SocietyContext);
  if (!context) throw new Error('useSociety must be used within SocietyProvider.');
  return context;
}
