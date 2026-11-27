import { useState } from 'react';

import { useSociety } from 'contexts/SocietyContext';
import { downloadMaintenanceReceipt } from 'utils/maintenanceReceipt';
import { PAYMENT_METHODS, PAYMENT_REFERENCE_LABELS } from 'common/constants';

import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';

import MainCard from 'ui-component/cards/MainCard';
import ResponsiveTable from 'ui-component/ResponsiveTable';
import RevertedPaymentHistory from './RevertedPaymentHistory';
import { UpiPaymentModal, useUpiPaymentsConfig } from 'features/upi-payments';

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const monthLabel = (month) => new Date(`${month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const createEmptyPayment = () => ({
  method: 'UPI',
  paymentDate: new Date().toISOString().slice(0, 10),
  reference: '',
  notes: ''
});

export default function MyMaintenance() {
  const { currentUser, currentSociety, bills, revertedPayments, submitPaymentRequest } = useSociety();
  const upi = useUpiPaymentsConfig();
  const [historyYear, setHistoryYear] = useState(new Date().getFullYear());
  const [selectedBill, setSelectedBill] = useState(null);
  const [upiBill, setUpiBill] = useState(null);
  const [paymentDetails, setPaymentDetails] = useState(createEmptyPayment);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const ownBills = bills.filter((bill) => bill.userId === currentUser.id).sort((a, b) => a.month.localeCompare(b.month));
  const pending = ownBills.filter((bill) => bill.status === 'pending');
  const paid = ownBills.filter((bill) => bill.status === 'paid' && Number(bill.month.slice(0, 4)) === historyYear);
  const creationYear = Math.max(
    Number(currentSociety?.createdAt?.slice(0, 4)) || historyYear,
    Number(currentUser?.createdAt?.slice(0, 4)) || historyYear
  );
  const historyYears = Array.from({ length: new Date().getFullYear() - Math.min(creationYear, new Date().getFullYear()) + 1 }, (_, index) =>
    new Date().getFullYear() - index
  );

  const openPaymentDialog = (bill) => {
    setError('');
    if (upi.enabled) {
      setUpiBill(bill);
      return;
    }
    setPaymentDetails(createEmptyPayment());
    setSelectedBill(bill);
  };

  const closePaymentDialog = () => {
    setSelectedBill(null);
    setError('');
  };

  const handleSubmitPayment = async (event) => {
    event.preventDefault();
    setError('');
    setSuccess('');
    try {
      await submitPaymentRequest(selectedBill, paymentDetails);
      setSuccess(`Your payment details for ${monthLabel(selectedBill.month)} have been submitted for review.`);
      closePaymentDialog();
    } catch (submitError) {
      setError(submitError.message);
    }
  };

  const paymentReferenceLabel = PAYMENT_REFERENCE_LABELS[paymentDetails.method];

  const renderRows = (items, isPaid) => (
    <ResponsiveTable minWidth={650}>
      <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell>Month</TableCell>
          <TableCell>Due date</TableCell>
          <TableCell>Amount</TableCell>
          <TableCell>Status</TableCell>
          <TableCell align="right">{isPaid ? 'Receipt' : 'Payment'}</TableCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {items.map((bill) => (
          <TableRow key={bill.id}>
            <TableCell>{monthLabel(bill.month)}</TableCell>
            <TableCell>{new Date(`${bill.dueDate}T00:00:00`).toLocaleDateString('en-IN')}</TableCell>
            <TableCell>{currency.format(bill.amount)}</TableCell>
            <TableCell>
              <Chip
                size="small"
                label={isPaid ? 'Paid' : bill.paymentRequest ? 'Awaiting review' : 'Pending'}
                color={isPaid ? 'success' : bill.paymentRequest ? 'info' : 'warning'}
              />
            </TableCell>
            <TableCell align="right">
              {isPaid ? (
                <Button size="small" onClick={() => downloadMaintenanceReceipt(bill, currentUser, currentSociety)}>
                  Download receipt
                </Button>
              ) : bill.paymentRequest ? (
                <Typography color="text.secondary" variant="body2">
                  Submitted · {bill.paymentRequest.method}
                </Typography>
              ) : (
                <Button size="small" variant="outlined" onClick={() => openPaymentDialog(bill)}>
                  Submit payment
                </Button>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
      </Table>
    </ResponsiveTable>
  );

  return (
    <Stack spacing={3}>
      <div>
        <Typography variant="h2">My Maintenance</Typography>
        <Typography color="text.secondary" sx={{ mt: 0.75 }}>
          Maintenance entries start from when your apartment was added. The society committee reviews submitted payment details.
        </Typography>
      </div>
      {error && !selectedBill && <Alert severity="error" onClose={() => setError('')}>{error}</Alert>}
      {success && <Alert severity="success" onClose={() => setSuccess('')}>{success}</Alert>}
      <MainCard title={`Unpaid maintenance · ${pending.length}`}>
        {pending.length ? (
          renderRows(pending, false)
        ) : (
          <Typography color="text.secondary">You have no pending maintenance bills.</Typography>
        )}
      </MainCard>
      <MainCard
        title={`Payment history · ${paid.length}`}
        headerSX={{
          alignItems: 'center',
          '& .MuiCardHeader-action': { alignSelf: 'center', my: 0 }
        }}
        secondary={
          <TextField
            select
            size="small"
            label="Year"
            value={historyYear}
            onChange={(event) => setHistoryYear(Number(event.target.value))}
            sx={{ width: 90 }}
          >
            {historyYears.map((year) => (
              <MenuItem key={year} value={year} disabled={year < creationYear}>
                {year}
              </MenuItem>
            ))}
          </TextField>
        }
      >
        {paid.length ? (
          renderRows(paid, true)
        ) : (
          <Typography color="text.secondary">
            {ownBills.some((bill) => bill.status === 'paid')
              ? `There are no paid maintenance receipts for ${historyYear}.`
              : 'Paid receipts will appear here after the cashier records your payment.'}
          </Typography>
        )}
      </MainCard>
      <RevertedPaymentHistory payments={revertedPayments} users={[currentUser]} isAdmin={false} />
      <Dialog open={Boolean(selectedBill)} onClose={closePaymentDialog} fullWidth maxWidth="sm">
        <form onSubmit={handleSubmitPayment}>
          <DialogTitle>Submit payment details</DialogTitle>
          <DialogContent>
            <Stack spacing={2} sx={{ pt: 1 }}>
              {error && <Alert severity="error">{error}</Alert>}
              <Typography color="text.secondary">
                Submit payment details for {selectedBill ? monthLabel(selectedBill.month) : ''} (
                {selectedBill ? currency.format(selectedBill.amount) : ''}). This sends a request to your society admins; it does not
                transfer money.
              </Typography>
              <TextField
                select
                label="Payment method"
                required
                value={paymentDetails.method}
                onChange={(event) => {
                  if (event.target.value === 'UPI' && upi.enabled) {
                    setUpiBill(selectedBill);
                    closePaymentDialog();
                    return;
                  }
                  setPaymentDetails({ ...paymentDetails, method: event.target.value, reference: '' });
                }}
              >
                {PAYMENT_METHODS.map((method) => (
                  <MenuItem key={method} value={method}>
                    {method}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                type="date"
                label="Payment date"
                required
                value={paymentDetails.paymentDate}
                onChange={(event) => setPaymentDetails({ ...paymentDetails, paymentDate: event.target.value })}
                slotProps={{ inputLabel: { shrink: true } }}
              />
              <TextField
                label={paymentReferenceLabel}
                required={paymentDetails.method !== 'Cash'}
                value={paymentDetails.reference}
                onChange={(event) => setPaymentDetails({ ...paymentDetails, reference: event.target.value })}
                helperText={paymentDetails.method === 'Cash' ? 'Optional' : 'Required for payment verification'}
              />
              <TextField
                label="Additional details"
                multiline
                minRows={2}
                value={paymentDetails.notes}
                onChange={(event) => setPaymentDetails({ ...paymentDetails, notes: event.target.value })}
              />
            </Stack>
          </DialogContent>
          <DialogActions sx={{ px: 3, pb: 2 }}>
            <Button onClick={closePaymentDialog}>Cancel</Button>
            <Button type="submit" variant="contained">Submit payment</Button>
          </DialogActions>
        </form>
      </Dialog>
      <UpiPaymentModal
        bill={upiBill}
        onClose={() => setUpiBill(null)}
        onSubmitted={setSuccess}
        onUseOtherMethod={() => {
          setPaymentDetails({ ...createEmptyPayment(), method: 'Cash' });
          setSelectedBill(upiBill);
          setUpiBill(null);
        }}
      />
    </Stack>
  );
}
