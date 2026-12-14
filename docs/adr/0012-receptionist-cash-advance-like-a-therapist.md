# The Receptionist's Cash Advance follows the Therapist rule

The Receptionist used to take Cash Advances against a running balance, repaid by a fixed CA Repayment each Payroll. One balance grew for months and was never closed, and the owner does not want that again (owner's decision, 2026-12-14). A Receptionist's Cash Advance now works like a Therapist's: only out of last week's Payroll (Sunday to Saturday) once it is generated and while it is still a draft, up to its net pay, and that Payroll takes it back in full. None before it is generated or after it is approved, and while an approved Payroll is not fully released the money goes out as a Release. We rejected keeping the running balance with a cap, which still lets a balance carry on, and advancing against pay not yet earned.

## Consequences

- Only the Super Admin gives the Receptionist a Cash Advance, as before.
- A balance from before this rule (an opening balance or older advances) is still repaid by the standing CA Repayment until it is cleared, and can be written off; the 13th Month Pay can still take a Cash Advance deduction. New advances never add to it.
