// Mock reminder channel: the message is the node's output, kept in the
// execution log. Swap for Email/Slack to send for real.
return $input.all().map(({ json: loan }) => {
  const days = loan.daysOverdue === 1 ? '1 day' : `${loan.daysOverdue} days`;
  const message = `Hi ${loan.borrower.firstName}, the ${loan.toolName} was due back on ${loan.dueDate} (${days} ago). Please return it to your neighbour.`;
  console.log(`[LendLoop mock reminder] to=${loan.borrower.id} loan=${loan.loanId}`);
  return {
    json: {
      loanId: loan.loanId,
      reminderDate: loan.asOf,
      status: 'sent',
      channel: 'mock',
      to: loan.borrower.id,
      message,
    },
  };
});
