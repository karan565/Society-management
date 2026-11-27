import { societyRequestOptions } from './workspace';

/**
 * Workspace mutations. Each one calls the API for the active society and then reloads the workspace
 * (via `runWorkspaceMutation`), exactly as the inline versions in the provider used to.
 */
export function createWorkspaceActions({ request, runWorkspaceMutation, societyId }) {
  const scope = societyRequestOptions(societyId);
  const call = (loadingMessage, path, method, body) =>
    request(path, { ...scope, method, body, loadingMessage });
  const mutate = (loadingMessage, path, method, body) =>
    runWorkspaceMutation(loadingMessage, () => call(loadingMessage, path, method, body));

  return {
    async createUser({ name, email, role, title, apartment, phone, password }) {
      const result = await mutate('Adding member…', '/users', 'POST', { name, email, role, title, apartment, phone, password });
      return result.user;
    },
    async setUserActive(userId, isActive) {
      await mutate('Updating member access…', `/users/${userId}/access`, 'PATCH', { isActive: Boolean(isActive) });
    },
    // Password resets do not change workspace data, so no reload.
    async resetUserPassword(userId, password) {
      await call('Resetting member password…', `/users/${userId}/password`, 'PUT', { password });
    },
    setMaintenance(month, amount, _actor, applyPermanently = false) {
      return mutate('Updating maintenance schedule…', '/maintenance/schedule', 'POST', { month, amount, applyPermanently });
    },
    async submitPaymentRequest(bill, paymentDetails) {
      const result = await mutate('Submitting payment request…', '/maintenance/bills/payment-request', 'POST', {
        ...paymentDetails,
        month: bill.month
      });
      return result.paymentRequest;
    },
    async acceptPaymentRequest(billId) {
      await mutate('Approving payment request…', `/maintenance/bills/${billId}/accept-payment-request`, 'POST');
    },
    async markBillPaid(bill, paymentDetails) {
      await mutate('Recording bill payment…', '/maintenance/bills/mark-paid', 'POST', {
        ...paymentDetails,
        userId: bill.userId,
        month: bill.month
      });
    },
    async revertBillPayment(billId) {
      await mutate('Reverting bill payment…', `/maintenance/bills/${billId}/revert-payment`, 'POST');
    },
    async addExpense(transaction) {
      const result = await mutate('Adding expense…', '/finances/transactions', 'POST', transaction);
      return result.transaction;
    },
    async updateExpense(transactionId, transaction) {
      const result = await mutate('Updating expense…', `/finances/transactions/${transactionId}`, 'PATCH', transaction);
      return result.transaction;
    },
    async setExpensesVisibleToResidents(visible) {
      await mutate('Updating expense visibility…', '/societies/current/finance-visibility', 'PATCH', {
        visible: Boolean(visible)
      });
    },
    async createComplaint(complaint) {
      const result = await mutate('Submitting complaint…', '/complaints', 'POST', complaint);
      return result.complaint;
    },
    async updateComplaintStatus(complaintId, status) {
      await mutate('Updating complaint status…', `/complaints/${complaintId}/status`, 'PATCH', { status });
    },
    async closeOwnComplaint(complaintId) {
      await mutate('Closing your complaint…', `/complaints/${complaintId}/status`, 'PATCH', { status: 'closed' });
    }
  };
}
