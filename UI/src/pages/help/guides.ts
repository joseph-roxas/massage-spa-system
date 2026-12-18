import type { HelpGuide } from '@spa/domain';

/**
 * The Help page's guides: short steps for each situation, in plain words, for the roles each is written for.
 * Rules come from GLOSSARY.md, docs/adr and docs/IMPLEMENTATION_PLAN.md; keep them in step when a rule changes.
 */
const DESK = ['receptionist', 'reliever', 'super_admin'] as const;
const RECEPTIONIST = ['receptionist', 'super_admin'] as const;
const OWNER = ['super_admin'] as const;
/** The desk's version of a fix only the owner can make. */
const DESK_ONLY = ['receptionist', 'reliever'] as const;

export const TOPICS = ['Daily routine', 'Closing the day', 'Fixing mistakes', 'Time records', 'Relief days', 'Pay and cash advances', 'Reports and expenses', 'Inventory', 'Phonebook', 'Staff records'] as const;

export const GUIDES: HelpGuide[] = [
  // Daily routine
  {
    id: 'opening',
    topic: 'Daily routine',
    title: 'Opening and clocking in',
    roles: DESK,
    steps: [
      'The shop opens at 2:00pm.',
      'On the front desk PC, open the Clock-in Screen from the login page. Each staff member taps their name and types their own PIN to clock in.',
      'Therapists who arrive first can clock in before anyone logs in.',
      'Log in as yourself on the front desk PC and open Front Desk.',
      'Check the Front Desk for amber or red messages, such as Top up petty cash or things to receive.',
    ],
    notes: ['A Therapist relieving the front desk ticks Relieving the front desk today when clocking in. See Relief days.'],
  },
  {
    id: 'walk-in',
    topic: 'Daily routine',
    title: 'Walk-ins and scheduled bookings',
    roles: DESK,
    steps: [
      'Walk-in: press New walk-in, pick the Guest (or save a new one), the service and how long.',
      'Leave the therapist on Next in Rotation unless the Guest asks for someone by name; then tick The guest asked for this therapist.',
      'Pick a free room when the service starts. Use the Guest’s favourite room if they ask.',
      'Booking for later: press Schedule booking. Only a booking that names a therapist holds that therapist.',
      'From 30 minutes before a booking, its therapist shows as Reserved. They can only take another Guest whose service ends before then.',
      'A Guest who has not arrived 15 minutes after their time is closed as a No-show by itself. If they come later, book them as a walk-in.',
    ],
  },
  {
    id: 'rotation',
    topic: 'Daily routine',
    title: 'Rotation: who takes the next Guest',
    roles: DESK,
    steps: [
      'Therapists take Guests in the order they clocked in.',
      'A Licensed Massage Therapist (LMT) goes first from clock-in until they finish their first Guest who did not ask for them.',
      'A therapist who finishes a service goes to the back of the line.',
      'A Guest who asks for a therapist by name does not use up that therapist’s place.',
      'No-shows and cancellations never change anyone’s place.',
    ],
  },
  {
    id: 'checkout',
    topic: 'Daily routine',
    title: 'Checkout with Cash or GCash',
    roles: DESK,
    steps: [
      'When the service is done, press Done on the room, then Check out.',
      'Pick the discount if any. Senior Citizen and PWD need the ID number.',
      'Enter how the Guest paid: Cash, GCash, or part of each.',
      'For GCash, always type the GCash reference number from the Guest’s phone.',
      'The payment must equal the bill. If the Guest’s GCash includes a tip, enter only the bill here and record the tip after: see “A tip paid by GCash”.',
      'One person paying for several Guests with one GCash transfer: each Guest’s sale is GCash, with the same reference.',
    ],
    notes: ['A mistake at checkout while the day is still open can be voided with a reason and checked out again.'],
  },
  {
    id: 'added-service',
    topic: 'Daily routine',
    title: 'Added time and Added Services',
    roles: DESK,
    steps: [
      'More time on the same massage: press Add time on the room, in 30-minute steps.',
      'A combo (C1–C7) cannot get added time. Add a 30-minute massage as a new service instead.',
      'Another service after this one: press Add service on the room. It starts by itself when the first one ends, in the same room.',
      'The whole stay is paid together at checkout.',
    ],
  },
  {
    id: 'vouchers',
    topic: 'Daily routine',
    title: 'Selling and using vouchers',
    roles: DESK,
    steps: [
      'Selling: press Sell vouchers, pick the buyer, the service and how many paid. Every 5 paid get 1 free.',
      'Pick each card you hand over. You can only sell cards you have received from the owner.',
      'Using one: at checkout choose Voucher and type the Voucher serial number. It must be for that exact service.',
      'A voucher is used once only. No upgrades, and no paying the difference.',
    ],
  },
  {
    id: 'cash-outs',
    topic: 'Daily routine',
    title: 'Cash-outs and laundry',
    roles: DESK,
    steps: [
      'Any cash taken out during the day is a Cash-out: press Cash-outs, choose what it is for, then Record Cash-out.',
      'Small buys (rice, pens, phone load) come from the petty cash.',
      'Laundry is paid from sales cash. Enter it day by day under Laundry per day, never as one total.',
      'A tip the Guest paid by GCash is a Cash-out too: choose GCash tip. See “A tip paid by GCash”.',
      'On-call therapists are paid their commission at Day Close by the system.',
    ],
  },
  {
    id: 'gcash-tip',
    topic: 'Daily routine',
    title: 'A tip paid by GCash',
    roles: DESK,
    steps: [
      'Check on the Guest’s phone that the tip was sent to the shop’s GCash, and get the reference number.',
      'On the Front Desk press Cash-outs and choose GCash tip.',
      'Pick the therapist, type the tip and the GCash reference number, then press Record Cash-out.',
      'Give the therapist that amount from the sales cash.',
      'Record it before Day Close. Typed wrong? Press Remove beside it and record it again, while the day is still open.',
    ],
    notes: [
      'Enter only the bill at checkout, not the tip. Service and tip sent together in one GCash transfer use the same reference number.',
      'Example: the bill is ₱500 and the Guest sends ₱700 in one GCash transfer. Check out GCash ₱500, then record a GCash tip of ₱200 with the same reference number, and give the therapist ₱200 from the sales cash.',
      'Two therapists tipped: record one entry for each.',
      'Don’t use Hand over cash or Petty cash for a tip.',
      'A tip is not a sale, an expense or commission. Day Close takes it off the expected cash and adds it to the GCash received.',
      'A tip given in cash goes straight to the therapist. Don’t record it.',
    ],
  },
  {
    id: 'gcash-tip-owner',
    topic: 'Daily routine',
    title: 'Check the tips paid by GCash',
    roles: OWNER,
    steps: [
      'Open Correct sales and pick the day. The Day Close card lists each GCash tip with the therapist, the amount and the reference number.',
      'Match the references with your GCash. There is nothing to confirm in Cash.',
    ],
    notes: [
      'The day’s expected GCash includes the tips. GCash in on the Daily sales report does not, because a tip is not a sale.',
      'On Daily sales, the cash given for tips is part of Paid out of cash.',
    ],
  },
  {
    id: 'petty-cash',
    topic: 'Daily routine',
    title: 'Topping up the petty cash',
    roles: DESK,
    steps: [
      'The petty cash is always ₱800, kept apart from sales cash.',
      'When it is below ₱800, the Front Desk shows Top up petty cash in amber.',
      'Press it to move that amount from sales cash into the petty cash.',
      'Do it any day it shows, and at the latest on Saturday before the handover.',
    ],
  },
  {
    id: 'payroll-payments',
    topic: 'Daily routine',
    title: 'Paying therapists their payroll',
    roles: RECEPTIONIST,
    steps: [
      'Open Payroll and find the therapist’s approved payroll for last week.',
      'Paying all of it: press Paid in full. Paying some now and the rest later: press Hand over part and type the amount.',
      'Leave Paid from shop cash ticked only when the money came out of the drawer.',
      'Type the amount you really handed over. Check it before saving.',
      'Record every payment before you count the drawer at Day Close.',
    ],
    notes: ['If you typed a wrong amount, don’t edit the payment. See “A payroll payment typed wrong”.'],
  },
  {
    id: 'handover-days',
    topic: 'Daily routine',
    title: 'Cash Handover days',
    roles: DESK,
    steps: [
      'Sunday to Wednesday: hand over the sales cash whenever it builds up.',
      'Thursday and Friday: don’t hand over unless the owner asks. That cash is kept for payroll, laundry and the petty cash.',
      'Saturday: hand over once last week’s payroll is paid, laundry is paid and the petty cash is back to ₱800.',
      'To hand over, press Hand over cash to the owner on the Front Desk and type the amount you give.',
      'Giving less than the shop should hold? Say why in the note.',
      'The handover shows Waiting for confirmation until the owner presses Received.',
    ],
    notes: [
      'A Reliever hands over all the sales cash at the end of every relief shift.',
      'Only cash given to the owner is a handover. A tip given to a therapist is not: record it as a GCash tip.',
      'Pressed by mistake? See the handover guide under Fixing mistakes.',
    ],
  },

  {
    id: 'turned-away',
    topic: 'Daily routine',
    title: 'Someone you could not serve (Turned away)',
    roles: DESK,
    steps: [
      'On the Front Desk, press the amber + Turned away button.',
      'Tap the reason. It is counted right away, and the number under the button goes up.',
      'Press it once for each person.',
      'Counted by mistake? Press the button again and choose Remove beside that entry, while the day is still open.',
    ],
    notes: ['A Guest who booked and did not come is a No-show, not Turned away.'],
  },
  {
    id: 'today-boxes',
    topic: 'Daily routine',
    title: 'Today’s Sales and Today’s Cash In',
    roles: DESK,
    steps: [
      'Today’s Sales is everything Guests paid today: Cash and GCash, vouchers included.',
      'Today’s Cash In is the cash part only. GCash is never in the drawer.',
      'Neither is the Day Close count: the drawer can also hold cash from earlier days, less anything paid out.',
    ],
  },

  // Closing the day
  {
    id: 'day-close',
    topic: 'Closing the day',
    title: 'Day Close, step by step',
    roles: DESK,
    steps: [
      'Make sure every Guest is finished and checked out. Mark Guests who never came as No-show.',
      'Record every payment that came out of the drawer today: payroll, laundry, cash advances, tips paid by GCash, petty cash top-up.',
      'If you are handing cash to the owner today, record the handover first.',
      'Now count only the cash left in the drawer, not the petty cash.',
      'Press Close the day and type that count in Cash counted.',
      'If the count is over or short, write in the note why.',
      'Press Yes, close the day.',
    ],
    notes: [
      'Never type the handover amount as the count. The count is only what stays in the drawer after the handover.',
      'Close on time: any time after 11:00pm is Overtime.',
      'Everyone still clocked in is clocked out at the close time.',
    ],
  },
  {
    id: 'early-close',
    topic: 'Closing the day',
    title: 'Closing early',
    roles: DESK,
    steps: ['Closing before 11:00pm (for example a power cut or a storm)? Press Early Close, give the reason, then Record Early Close.', 'Then close the day as usual.'],
  },

  // Fixing mistakes
  {
    id: 'cancel-added',
    topic: 'Fixing mistakes',
    title: 'Cancel an Added Service before it is paid',
    roles: DESK,
    steps: [
      'Press Cancel added service on the room, or on its line at checkout.',
      'Type the reason.',
      'The Guest pays nothing for it and the therapist earns nothing for it.',
    ],
    notes: [
      'Cancel after 15 minutes only if it was entered by mistake. A Guest who stops after 15 minutes still pays the whole service.',
      'The owner sees every cancelled Added Service.',
      'Already paid? Only the owner can take it out.',
    ],
  },
  {
    id: 'wrong-paid-desk',
    topic: 'Fixing mistakes',
    title: 'A wrong or forgotten service, already paid',
    roles: DESK_ONLY,
    steps: ['Don’t record it again or void anything after the day is closed.', 'Tell the owner which Guest, which service and what really happened. The owner fixes it under Correct sales.'],
  },
  {
    id: 'remove-service',
    topic: 'Fixing mistakes',
    title: 'Remove a wrong service that was already paid',
    roles: OWNER,
    steps: [
      'Open Correct sales and pick the day.',
      'On the wrong Added Service, choose Correct… → Remove service.',
      'Type the reason and save.',
    ],
    notes: [
      'It then counts in no sales, commission or royalty. On a closed day the expected cash drops; the count stays as it was.',
      'Not possible once that therapist’s payroll for the week is approved.',
    ],
  },
  {
    id: 'add-service',
    topic: 'Fixing mistakes',
    title: 'Add a service the desk forgot',
    roles: OWNER,
    steps: [
      'Open Correct sales and pick the day.',
      'On the last service of that Guest’s stay, choose Correct… → Add a service after this.',
      'Pick the service, the therapist, when it started and how it was paid. Check the preview line.',
      'Type the reason and save.',
    ],
  },
  {
    id: 'payment-method',
    topic: 'Fixing mistakes',
    title: 'A wrong payment method or amount',
    roles: DESK,
    steps: [
      'Day still open: void the checkout with a reason, then check out again with the right method and amount.',
      'Day already closed: tell the owner. Don’t record the sale again.',
    ],
  },
  {
    id: 'payment-method-owner',
    topic: 'Fixing mistakes',
    title: 'Correct a payment method on a closed day',
    roles: OWNER,
    steps: [
      'Open Correct sales and pick the day.',
      'On the sale, choose Correct… → Payment method.',
      'Pick Cash or GCash for each part. GCash needs the reference.',
      'Type the reason and save. The day’s expected cash and GCash move; the count stays.',
    ],
    notes: ['A wrong service or time: use Correct… → Service or Added time on that sale.'],
  },
  {
    id: 'handover-mistake-desk',
    topic: 'Fixing mistakes',
    title: 'Hand over cash was pressed by mistake',
    roles: DESK_ONLY,
    steps: [
      'Before the day is closed: open Cash, find the handover under History and press Remove.',
      'After the day is closed: tell the owner. Only the owner can remove it then.',
    ],
    notes: [
      'Was the cash a tip the Guest paid by GCash? While the day is open, remove the handover and record a GCash tip instead.',
      'Count the cash that is really in the drawer at Day Close, even when the handover makes it look over.',
    ],
  },
  {
    id: 'handover-mistake-owner',
    topic: 'Fixing mistakes',
    title: 'Remove a handover that never happened',
    roles: OWNER,
    steps: [
      'First ask where the cash went. Remove the handover only if no cash left the drawer.',
      'Don’t press Received. A confirmed handover can’t be removed.',
      'Open Cash and find the handover under History.',
      'Press Remove. If its day is closed, give a short reason.',
    ],
    notes: [
      'On a closed day, the expected cash goes up by that amount and the variance follows. The cash counted stays the same.',
      'If the cash was given to a therapist for a tip sent to your GCash and the day is closed, keep the handover: press Received and write that in the note.',
      'Still short after removing it? The count may have been typed wrong: see Correct the cash count.',
      'The removal is listed under that day’s Corrections in Correct sales.',
    ],
  },
  {
    id: 'count-desk',
    topic: 'Fixing mistakes',
    title: 'The cash count was typed wrong',
    roles: DESK_ONLY,
    steps: [
      'Once the day is closed, only the owner can change the count.',
      'Tell the owner what was really in the drawer and why it was typed wrong.',
      'Write it in the next Day Close note too.',
    ],
  },
  {
    id: 'count-owner',
    topic: 'Fixing mistakes',
    title: 'Correct the cash count',
    roles: OWNER,
    steps: [
      'Open Correct sales and pick the day.',
      'On the Day Close card, press Correct count.',
      'Type the cash that was really left in the drawer and the reason. Press Save count.',
      'The day’s variance follows, and the next days start from the corrected count.',
    ],
    notes: [
      'Payroll paid after the drawer was counted: correct the count to what was left after the payment.',
      'The handover amount typed as the count: correct it to what stayed in the drawer after the handover.',
      'Every correction is listed under the day’s close note.',
    ],
  },
  {
    id: 'payroll-typed-wrong',
    topic: 'Fixing mistakes',
    title: 'A payroll payment typed wrong',
    roles: RECEPTIONIST,
    steps: [
      'Example: ₱1,500 was typed, but ₱1,400 was really given. The other ₱100 was paid the next day.',
      'Don’t edit or remove the payment.',
      'At each Day Close, count what is really in the drawer.',
      'The first day shows over by ₱100 and the next day short by ₱100. Together they cancel out.',
      'Write a Day Close note on both days, for example “₱100 of a payroll payment was typed today but paid tomorrow”.',
    ],
    notes: ['Paid with money that was not from the drawer? Tell the owner, who marks the payment Not from the shop’s cash.'],
  },
  {
    id: 'not-from-shop',
    topic: 'Fixing mistakes',
    title: 'Pay or a cash advance not paid from the drawer',
    roles: OWNER,
    steps: [
      'Open the payslip (for payroll) or Payroll → Cash Advances (for a cash advance).',
      'On that payment, press Not from the shop’s cash and give the reason.',
      'The sales cash gets that amount back. On a closed day the expected cash and variance follow.',
    ],
  },

  // Time records
  {
    id: 'forgot-clock-out',
    topic: 'Time records',
    title: 'Forgotten clock-outs and Auto Clock-out',
    roles: DESK,
    steps: [
      'Anyone still clocked in is clocked out by the system at Day Close.',
      'If the day was never closed, they are clocked out at 6:00am, at that day’s close time (or 11:00pm).',
      'Fix a wrong time on Time Records: press Edit on the entry, type the real time and the reason.',
      'Every one of these goes to the owner to check.',
    ],
  },
  {
    id: 'dtr-review',
    topic: 'Time records',
    title: 'DTR Review',
    roles: OWNER,
    steps: [
      'Time Records lists every entry added by hand, corrected, clocked out by the system, or still missing a clock-out.',
      'Check each one. Correct it if needed, or tick Reviewed.',
      'Once reviewed, the desk can no longer change it.',
    ],
  },
  {
    id: 'late-walk-in',
    topic: 'Time records',
    title: 'A Guest served before you could record them',
    roles: DESK,
    steps: [
      'Press New walk-in and tick Already served before I could record it (late entry).',
      'Enter the therapist, room, and the real start and finish times.',
      'It counts in the rotation by its real times. The owner sees it as entered late.',
    ],
  },

  // Relief days
  {
    id: 'relief',
    topic: 'Relief days',
    title: 'Relief days and Relievers',
    roles: DESK,
    steps: [
      'On the Receptionist’s rest day or absence, a Reliever runs the front desk.',
      'The Reliever clocks in on the Clock-in Screen and ticks Relieving the front desk today.',
      'Then log in with the shared Reliever login. It only works while someone is clocked in on a relief shift.',
      'A therapist on relief does no massages that day and is out of the rotation.',
      'At the end: close the day, then hand over all the sales cash to the owner. The petty cash stays at ₱800.',
    ],
    notes: ['The Reliever login cannot pay payroll or see payslips.'],
  },

  // Pay and cash advances
  {
    id: 'ca-therapist',
    topic: 'Pay and cash advances',
    title: 'Cash advances for therapists',
    roles: RECEPTIONIST,
    steps: [
      'A therapist can only get a cash advance after last week’s payroll is made and while it is still a draft.',
      'The most they can get is that payroll’s net pay.',
      'Once that payroll is approved but not fully paid, there is no cash advance. Give them their pay with Hand over part instead.',
      'Give it from Payroll → Cash Advances with Give CA. It comes off that payroll.',
    ],
  },
  {
    id: 'ca-receptionist',
    topic: 'Pay and cash advances',
    title: 'The Receptionist’s cash advance',
    roles: RECEPTIONIST,
    steps: [
      'It follows the same rule as a therapist’s: only out of last week’s payroll (Sunday to Saturday), once it is made and while it is still a draft.',
      'The most is that payroll’s net pay, and that payroll takes it back in full.',
      'Only the owner can give it.',
      'There is no advance on pay not earned yet, and no balance paid back over several weeks.',
    ],
    notes: ['My Pay shows every advance and repayment.'],
  },
  {
    id: 'payroll-week',
    topic: 'Pay and cash advances',
    title: 'Make and approve the weekly payroll',
    roles: RECEPTIONIST,
    steps: [
      'Wait until the week is over and every day in it is closed. Therapists are paid Monday to Sunday, the Receptionist Sunday to Saturday.',
      'Open Payroll, check the dates at the top and press Generate payroll. Something changed after that? Press Recompute drafts.',
      'Click a name to check the payslip: days, commission, deductions and cash advances.',
      'The owner presses Approve on a payslip, or Approve all on the list. Only an approved payroll can be paid.',
      'Pay it and record it. See “Paying therapists their payroll”.',
    ],
    notes: [
      'Only the owner makes and approves the Receptionist’s payroll.',
      'Found a mistake after approving? Before any of it is paid, the owner can press Back to draft and give the reason.',
      'Payrolls of finished weeks still in draft show under Needs attention on the owner’s Dashboard.',
    ],
  },
  {
    id: 'december-pay',
    topic: 'Pay and cash advances',
    title: 'Work out and pay the December bonuses',
    roles: OWNER,
    steps: [
      'Open Payroll → December pay and check the year.',
      'For therapists, type the Percentage and press Compute. The suggestion above it shows what each percentage would cost and the profit left.',
      'For the Receptionist, press Compute under 13th Month Pay. To take a Cash Advance off it, type the amount and save.',
      'Click a name to see how the amount was worked out, then press Print for the page to sign.',
      'Press Mark paid once the money is given.',
    ],
    notes: [
      'Preview means it is too early: compute again after the cut-off week in December. The first bonus marked paid fixes the cut-off.',
      'Deferred Deductions come off the Year-end Bonus when you mark it paid.',
      'On-call therapists get no Year-end Bonus.',
      'Paid ones are kept under Reports → Bonuses.',
    ],
  },
  {
    id: 'thirteenth-my-pay',
    topic: 'Pay and cash advances',
    title: 'Your 13th Month Pay',
    roles: RECEPTIONIST,
    steps: [
      'Open My Pay. Under 13th Month Pay there is one line for each year once it is paid.',
      'Each line shows the 13th Month Pay, any Cash Advance taken off it, what you took home and the day it was paid.',
      'Press Print for the same page you signed when it was paid.',
    ],
    notes: ['A 13th Month Pay still being worked out does not show until the owner marks it paid.'],
  },
  {
    id: 'bonuses-report',
    topic: 'Pay and cash advances',
    title: 'Look up or reprint a past bonus',
    roles: OWNER,
    steps: [
      'Open Reports → Bonuses and pick the year.',
      'Year-end Bonuses for therapists come first, by bonus year, then 13th Month Pay. Pick a name under Staff to see one person.',
      'Press Print on a line for the same page that was handed out, with the reasons for Deferred Deductions and any refund.',
    ],
    notes: ['Only paid bonuses are listed. For a therapist’s weekly pay, use Reports → Payroll with the same name.'],
  },
  {
    id: 'minimum-wage-what-if',
    topic: 'Pay and cash advances',
    title: 'What a daily minimum for therapists would cost',
    roles: OWNER,
    steps: [
      'Open Reports → Minimum wage what-if and pick the dates, for example This year.',
      'Start with In short: it says whether the shop could have paid it.',
      'Read What the numbers say for the reasons, then What if fewer therapists worked each day for the options.',
      'Follow What to do next in order, and settle Check these before deciding with DOLE and your bookkeeper.',
      'The table below shows the figures behind it. Top-up is what the shop would add so no day pays less than the minimum. Days with higher commission stay as they are.',
      'Tick By month to see slow months, or pick a name under Staff to see one therapist.',
      'To try another amount, type it under Daily minimum. Leave it empty to use the one in Settings.',
    ],
    notes: [
      'It is a what-if: nobody’s pay changes.',
      'The explanation is written from the dates you pick, so a short or unusual period gives a misleading answer. Use at least three months.',
      'The fewer-therapists figures are estimates: same guests, shared evenly.',
      'From go-live each day is compared on its own. Before that only weekly totals are known, so the real top-up for those weeks would be higher.',
      'It leaves out 13th Month Pay, holiday, overtime and night pay, and higher SSS, PhilHealth and Pag-IBIG.',
    ],
  },
  {
    id: 'leave-file',
    topic: 'Pay and cash advances',
    title: 'File leave as the Receptionist',
    roles: RECEPTIONIST,
    steps: [
      'Open My Leave and choose Service Incentive Leave for planned time off, or Sick Leave if you were ill.',
      'Pick the day, type the reason and press File leave. Each request is one day; file again for another.',
      'The owner approves or declines it, and the answer shows on the same page. Until then you can withdraw it.',
      'Approved paid leave is on your payslip for that week. If that payroll was already approved, it is on the next one.',
    ],
    notes: [
      'After one year of service there are 5 days of each every year. Sick Leave starts in January 2027.',
      'File planned leave at least one day before the day off.',
      'File a sick day from home, or within 2 days of coming back: back on Monday means by Wednesday. Filed later, it is unpaid.',
      'With no Sick Leave left, a sick day uses your Service Incentive Leave.',
      'Unpaid Leave is for planned days off when no Service Incentive Leave is left.',
      'Sundays (the Rest Day) need no leave, and a Regular Holiday is paid without it.',
    ],
  },
  {
    id: 'leave-approve',
    topic: 'Pay and cash advances',
    title: 'Approve the Receptionist’s leave and pay unused Service Incentive Leave',
    roles: OWNER,
    steps: [
      'A new request shows under Needs attention on the Dashboard. Open Leave and press Approve or Decline.',
      'Approved paid leave goes on the payroll by itself, at the daily rate. Arrange a Reliever for the day.',
      'If they came to work after all, press Cancel on that day before its payroll is approved. The day can then be used again.',
      'After the year ends, unused days show under Unused Service Incentive Leave in cash. Press Add to payroll.',
      'It shows there too when the Receptionist leaves or moves to another position, pro-rated for the part of the year worked.',
    ],
    notes: [
      'Paid leave taken counts toward 13th Month Pay. Unused leave paid in cash does not.',
      'Unused Sick Leave ends with the year and is never paid in cash.',
      'You can ask for a medical certificate before you approve a sick day.',
      'Days already taken beyond the pro-rated share are not taken back.',
    ],
  },
  {
    id: 'deferred',
    topic: 'Pay and cash advances',
    title: 'Deferred Deductions',
    roles: RECEPTIONIST,
    steps: [
      'SSS, PhilHealth and Pag-IBIG are taken from each therapist’s weekly pay.',
      'In a slow week they stop where the therapist would take home less than the set minimum. The rest is owed: a Deferred Deduction.',
      'A week away with no work is owed in full, because the shop still pays the agencies.',
      'What is owed comes off the last working week’s pay or the Year-end Bonus, or sooner if the therapist asks.',
      'Every payslip shows the weeks still owed and the total.',
    ],
    notes: [
      'Deferred Deductions are counted by bonus year. A bonus year runs from the day after last year’s cut-off to this year’s cut-off, the end of the last finished therapist pay week when the Year-end Bonus is worked out, and it is named by the December it is paid in.',
      'A week after the cut-off belongs to next year: what is owed for it comes off next year’s Year-end Bonus.',
      'Payroll → Deferred Deductions opens on the open bonus year. Pick a paid year at the top to read what was owed then and what took it.',
    ],
  },
  {
    id: 'overtime',
    topic: 'Pay and cash advances',
    title: 'Overtime',
    roles: RECEPTIONIST,
    steps: ['Any time worked after 11:00pm is Overtime.', 'Close the day on time, so you don’t run overtime without need.'],
  },

  // Reports and expenses
  {
    id: 'handover-receive',
    topic: 'Reports and expenses',
    title: 'Receive a Cash Handover',
    roles: OWNER,
    steps: [
      'Count the cash you were given.',
      'Open Cash, find the handover and press Received.',
      'Type the amount you counted and the date. If someone took it for you, choose Someone for me and type their name.',
      'If the amount is different from the handover, say why.',
      'Press Confirm received.',
    ],
    notes: [
      'No cash was really given? Don’t press Received. See “Remove a handover that never happened”.',
      'A confirmed handover can’t be removed.',
    ],
  },
  {
    id: 'which-report',
    topic: 'Reports and expenses',
    title: 'Which report to open',
    roles: OWNER,
    steps: [
      'Daily sales: sales, cash in and out, and the cash to hand over, day by day.',
      'Payments: one payment, its time, guest and GCash reference.',
      'Sales per therapist and Therapist Commission: who did how many services, and what each one earned.',
      'Guests per day and Services by time of day: your busy and slow days and hours.',
      'Discounts & FOCs: what was given away, and why.',
      'Payroll and Bonuses: what each person was paid.',
      'Minimum wage what-if: what a guaranteed daily minimum would cost.',
      'Inventory and Expenses: what was used and what was spent. For profit, open Finance.',
    ],
    notes: [
      'Pick the dates at the top first. Under each table you can read what the columns mean.',
      'Press Excel or CSV to save a copy.',
    ],
  },
  {
    id: 'which-report-desk',
    topic: 'Reports and expenses',
    title: 'Which report to open',
    roles: DESK_ONLY,
    steps: [
      'Daily sales: sales, cash in and out, and the cash to hand over, day by day.',
      'Payments: one payment, its time, guest and GCash reference.',
      'Guests per day: walk-ins, scheduled guests, Senior and PWD, and no-shows.',
      'The Receptionist also has Therapist Commission (each service and what it earned) and Therapist Changes (who took over a service, and why).',
    ],
    notes: [
      'The Receptionist can pick any dates. The Reliever Login shows today only.',
    ],
  },
  {
    id: 'expenses-month',
    topic: 'Reports and expenses',
    title: 'Record and confirm expenses',
    roles: OWNER,
    steps: [
      'Open Expenses. The Spending tab shows one month at a time.',
      'Monthly bills are drafted for you and marked Not confirmed. Press Edit if the amount is different, then Paid once you have paid it.',
      'For any other bill, press Add expense.',
      'For the royalty, open the Royalty tab, check the month and press Paid there.',
      'To change which bills repeat every month, open Monthly & categories.',
    ],
    notes: [
      'An expense not confirmed yet is not counted, so the profit looks higher than it is.',
      'Don’t add laundry, petty cash or stock bought through Inventory: they are counted already.',
      'Payroll is not an expense here. Finance takes it off the profit.',
    ],
  },

  // Inventory
  {
    id: 'stock-desk',
    topic: 'Inventory',
    title: 'Stock at the shop: receive, use and ask for more',
    roles: DESK,
    steps: [
      'When items arrive, open Inventory. Under For receiving, count them, press Received and type how many really came.',
      'Taking something for use, such as oil: press Use on its line and type how many.',
      'Something broke, wore out or got lost: press Discard on its line and say why.',
      'Running low: press Ask for items, or Ask on the item’s line, and type how many you need.',
    ],
    notes: [
      'Items marked Low need asking soon.',
      'Fewer came than were sent? Type what really came. The owner is told about the rest.',
    ],
  },
  {
    id: 'stock-owner',
    topic: 'Inventory',
    title: 'Buy stock and send it to the shop',
    roles: OWNER,
    steps: [
      'Everything you buy goes into your storage first: press Record a purchase on the Stock tab.',
      'Open Requests to see what the shop asked for and press Send, or press Send to shop on the Stock tab.',
      'The shop’s count goes up only when the desk presses Received.',
      'If fewer arrived, it shows under Short on arrival. Press Still in my storage or Lost.',
    ],
    notes: [
      'A purchase counts as an expense on the day it was bought, so don’t add it under Expenses.',
      'Tick Paid from the shop’s sales cash today only if the money came out of the drawer.',
    ],
  },

  // Phonebook
  {
    id: 'phonebook-find',
    topic: 'Phonebook',
    title: 'Find a number to call',
    roles: DESK,
    steps: [
      'Open Phonebook in the menu and pick a tab: Guests, Vendors & services, Government or Staff.',
      'Type part of the name or number in the search box.',
      'On a phone, tap the number to call it.',
    ],
    notes: ['In an emergency, call 911. Talisay Rescue, police and fire numbers are under Government.'],
  },
  {
    id: 'phonebook-edit',
    topic: 'Phonebook',
    title: 'Add or correct a contact',
    roles: DESK,
    steps: [
      'Open the right tab. Press Add guest, Add vendor or service, or Add agency, or Edit on a line.',
      'More than one number? Put a comma between them.',
      'Guests are the same records as on the Guests page, so search first: don’t add someone twice.',
      'Repairs, laundry and the franchisor go under Vendors & services. Tick Items are bought from them only for suppliers of stock.',
    ],
    notes: ['Only the owner can delete. On the Staff tab you can correct an address, contact number or emergency contact, but not a name: tell the owner if a name is wrong.'],
  },
  {
    id: 'phonebook-check',
    topic: 'Phonebook',
    title: 'Government numbers marked Not checked yet',
    roles: DESK,
    steps: [
      'These numbers were found online or just changed, and nobody has called them yet.',
      'Call the number. If it is wrong, press Edit and type the right one.',
      'Once you have reached them, press It works. Today’s date is kept beside it.',
      'Start with police, fire and Talisay Rescue. Don’t test 911: it is for real emergencies only.',
    ],
  },
  {
    id: 'phonebook-delete',
    topic: 'Phonebook',
    title: 'Delete or hide a contact',
    roles: OWNER,
    steps: [
      'Press Delete on its line in the Phonebook.',
      'A Guest with bookings or vouchers can’t be deleted. If it is a duplicate, open the Guest to keep and merge the other into it.',
      'A vendor with purchases can’t be deleted either. Press Hide instead: the desk no longer sees it, and Show again brings it back.',
    ],
  },

  // Staff records
  {
    id: 'staff-emergency',
    topic: 'Staff records',
    title: 'Reach a staff member or their family',
    roles: DESK,
    steps: ['Open Phonebook → Staff.', 'Each active staff member’s address, contact number and emergency contact are listed, by surname.', 'Use these only for work or an emergency, and don’t share them with Guests.'],
  },
  {
    id: 'staff-contacts-desk',
    topic: 'Staff records',
    title: 'Correct a staff member’s address or numbers',
    roles: RECEPTIONIST,
    steps: [
      'Open Phonebook → Staff and press Edit on their line.',
      'Change the address, contact number, or the emergency contact’s name, relationship or number. Clear a box to remove it.',
      'Press Save. It changes their staff record itself, and the owner can see who changed what.',
    ],
    notes: ['Names can’t be changed here: tell the owner if one is wrong.', 'The shared relief login can only read the Staff tab.'],
  },
  {
    id: 'staff-contacts',
    topic: 'Staff records',
    title: 'Add contact and emergency numbers',
    roles: OWNER,
    steps: [
      'Open Settings → Staff. Anyone marked Contact details missing needs them.',
      'On their line, choose Actions… → Edit and fill in Contact details.',
      'The desk sees them under Phonebook → Staff, but nothing else of the record. The Receptionist can also correct them there; names and the rest stay yours to change.',
    ],
  },
  {
    id: 'staff-leaves',
    topic: 'Staff records',
    title: 'When a staff member leaves',
    roles: OWNER,
    steps: [
      'Open Settings → Staff and choose Actions… → Deactivate… on their line.',
      'Pick Resigned, Terminated or Other, and their last day worked. Comments are optional, and only you see them.',
      'Press Deactivate. Their login, if they have one, stops working at once.',
      'To correct the details later, show Inactive and choose Actions… → Leaving details.',
      'If they come back, choose Actions… → Reactivate, then enable their login under Users.',
    ],
    notes: ['The Staff profile prints Resigned or Terminated with the date. The Certificate of Employment never says why they left.'],
  },
  {
    id: 'staff-role',
    topic: 'Staff records',
    title: 'When a staff member moves to another position',
    roles: OWNER,
    steps: [
      'Don’t deactivate them or add them again.',
      'Open Settings → Staff and choose Actions… → Role & history, then Change role….',
      'Pick the new role, the date it starts and its pay. They stay one record, with their history.',
    ],
  },
  {
    id: 'staff-certificates',
    topic: 'Staff records',
    title: 'Add or renew a certificate',
    roles: OWNER,
    steps: [
      'Open Settings → Staff and choose Actions… → Certificates on their line to see those on file.',
      'Press Add certificate, fill it in and press Save certificate. A link to the scan is optional.',
      'For a renewal, add the new one and keep the old: the profile then shows the old one as Renewed.',
    ],
  },
  {
    id: 'logins',
    topic: 'Staff records',
    title: 'Approve a new login or reset a password',
    roles: OWNER,
    steps: [
      'Open Settings → Users.',
      'A new person signs up on the login page and shows under Pending requests. Choose their role and press Approve.',
      'Someone forgot their password? Press Reset password on their line, type a temporary one and tell them.',
      'To stop someone from logging in, press Disable.',
    ],
    notes: [
      'Reject a request from anyone you don’t know.',
      'Change the Reliever Login’s password after a Reliever from outside the shop finishes: everyone who used it knows it.',
    ],
  },
  {
    id: 'staff-print',
    topic: 'Staff records',
    title: 'Print a Staff profile or Certificate of Employment',
    roles: OWNER,
    steps: [
      'Open Settings → Staff and choose Actions… → Print… on their line.',
      'Pick Staff profile or a certificate on file. For a Certificate of Employment, type its purpose if any, then Print COE.',
      'Check the page, then press Print. Use A4 paper and leave Scale on Default. To drop the web address from a Staff profile, untick Headers and footers under More settings.',
      'Sign the Certificate of Employment: it is not valid without a signature.',
    ],
    notes: ['The name and title under the signature line come from Settings → Business.'],
  },
];
