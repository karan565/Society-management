import { USER_ROLES } from 'common/constants';
import { buildMaintenanceEntries } from 'utils/maintenanceEntries';

export function emptyWorkspace() {
  return {
    societies: [],
    currentSociety: null,
    users: [],
    allUsers: [],
    bills: [],
    revertedPayments: [],
    expenses: [],
    availableFund: 0,
    complaints: [],
    currentYear: new Date().getFullYear()
  };
}

/** `{ societyId }` request option (sent as the X-Society-Id header) when a society is selected. */
export const societyRequestOptions = (societyId) => (societyId ? { societyId } : {});

/**
 * Fetches everything the app needs for one society.
 *
 * Request flow (was: sequential waterfalls):
 *  - Super Admin: [societies, users] -> pick society -> [current society + scoped data] in parallel
 *  - Admin:       [current society + scoped data] in parallel (their society id is already known)
 *  - Resident:    current society -> scoped data (the finance call depends on the visibility flag)
 *
 * @param {object} user         signed-in user
 * @param {string|null} preferredSocietyId  remembered society (Super Admin only)
 * @param {(path: string, options?: object) => Promise<any>} request  API request function
 * @returns {Promise<{ workspace: object, selectedSocietyId: string|null }>}
 */
export async function fetchWorkspace(user, preferredSocietyId, request) {
  const isSuperAdmin = user.role === USER_ROLES.SUPER_ADMIN;
  const isResident = user.role === USER_ROLES.RESIDENT;

  let societies = [];
  let allUsers = [];
  let selectedSocietyId = user.societyId ?? null;

  if (isSuperAdmin) {
    const [societiesResult, usersResult] = await Promise.all([request('/societies'), request('/users')]);
    societies = societiesResult.societies;
    allUsers = usersResult.users;
    const activeSocieties = societies.filter((society) => society.isActive !== false);
    selectedSocietyId =
      activeSocieties.find((society) => society.id === preferredSocietyId)?.id || activeSocieties[0]?.id || null;

    if (!selectedSocietyId) {
      return { workspace: { ...emptyWorkspace(), societies, allUsers }, selectedSocietyId: null };
    }
  }

  const societyPromise = request('/societies/current', societyRequestOptions(isSuperAdmin ? selectedSocietyId : null));

  const scope = societyRequestOptions(selectedSocietyId);
  const loadScoped = (currentSociety) => {
    const transactionsRequest =
      isResident && !currentSociety.expensesVisibleToResidents
        ? Promise.resolve({ transactions: [] })
        : request('/finances/transactions', scope);
    return Promise.all([
      isResident ? Promise.resolve({ users: [user] }) : request('/users', scope),
      request(`/maintenance/bills?year=${new Date().getFullYear()}`, scope),
      request('/complaints', scope),
      request('/finances/balance', scope),
      transactionsRequest
    ]);
  };

  let currentSociety;
  let scoped;
  if (isResident) {
    // The finance call depends on the society's visibility flag, so a resident's society loads first.
    currentSociety = (await societyPromise).society;
    selectedSocietyId = currentSociety.id;
    societies = [currentSociety];
    scoped = await loadScoped(currentSociety);
  } else {
    // Non-residents never gate on the visibility flag, so the society fetch runs alongside the rest.
    const [societyResult, scopedResult] = await Promise.all([societyPromise, loadScoped({})]);
    currentSociety = societyResult.society;
    if (!isSuperAdmin) societies = [currentSociety];
    scoped = scopedResult;
  }

  const [usersResult, billsResult, complaintsResult, balanceResult, transactionsResult] = scoped;
  const users = usersResult.users;
  return {
    selectedSocietyId,
    workspace: {
      societies,
      currentSociety,
      users,
      allUsers: isSuperAdmin ? allUsers : users,
      bills: buildMaintenanceEntries(users, currentSociety, billsResult.bills),
      revertedPayments: billsResult.revertedPayments || [],
      expenses: transactionsResult.transactions,
      availableFund: balanceResult.availableFund,
      complaints: complaintsResult.complaints,
      currentYear: billsResult.currentYear
    }
  };
}
