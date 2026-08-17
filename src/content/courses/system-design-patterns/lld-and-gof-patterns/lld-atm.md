---
title: "LLD: ATM"
description: "Model the ATM session as a State machine, dispense cash with a Chain of Responsibility, and keep debit and dispense atomic."
order: 12
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, state-pattern, chain-of-responsibility, transactions, concurrency]
companies: [Goldman-Sachs, Visa, "HDFC-Bank", Amazon, Oracle]
---

## Problem Statement

Design the software that runs on a single **Automated Teller Machine**: the customer inserts a card, authenticates with a PIN, picks an operation (withdraw, deposit, balance inquiry, mini-statement), and the machine talks to a bank backend to authorize and post the transaction — then dispenses cash, prints a receipt, and ejects the card.

The interviewer is testing whether you can model a **session as a finite-state machine** cleanly, whether you can decompose the cash dispenser without a pile of `if/else`, and — the staff-level bar — whether you understand **atomicity across a debit and a physical dispense** when either side can fail. This is an LLD problem: the answer is a set of classes and interfaces, not a cluster diagram.

## Functional Requirements

- **Authenticate**: read the card, prompt for a PIN, allow a bounded number of attempts (3), then retain or eject the card.
- **Withdraw**: check the requested amount against the account balance *and* the machine's cash inventory; dispense exact notes; post the debit.
- **Deposit**: accept cash/cheque, provisionally credit, post to the bank.
- **Balance inquiry** and **mini-statement** (last N transactions).
- **Session lifecycle**: idle → card inserted → authenticated → transaction → dispense/complete → eject; plus **cancel** and **inactivity timeout** at almost any step.
- **Receipt** printing, optional.

## Non-Functional Requirements

- **Atomicity**: the machine must *never* dispense cash without a matching debit, and never debit without dispensing — or it must automatically **reverse** the debit. This is the crux.
- **Security**: the PIN is never stored or logged in plaintext; it is encrypted at the pin-pad (in reality a hardware EPP) and only a PIN block leaves the terminal. Sessions are isolated — one card's context never leaks into the next.
- **Auditability**: every step (auth attempt, authorize, dispense, reverse) is written to an append-only journal before the machine acts on it.
- **Availability under network loss**: degrade gracefully — decline rather than risk an un-reconciled debit.

## Capacity Estimation

For LLD, "Scale & Constraints" means concurrency, object counts, and thread-safety — not QPS.

- **Concurrency on the terminal itself**: one customer at a time. The session state machine is effectively single-threaded per machine; you do **not** need locks inside the ATM session.
- **The real concurrency is on the account**, mutated from many channels at once (other ATMs, POS, net-banking). Two withdrawals debiting the same balance race — resolved at the **bank backend**, not the ATM. This is the classic lost-update problem; see [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).
- **Cash inventory math**: a cassette holds ~2,000 notes per denomination. With ₹2000/₹500/₹100 cassettes that is a ceiling near ₹52 lakh; a ₹10,000 withdrawal in ₹500s consumes 20 notes. The dispense algorithm must respect per-denomination counts, not just the total.
- **Reversal window**: a debit is authorized, then the dispenser is commanded. If the dispenser fails, the reversal must fire within the network's timeout (typically seconds) or the transaction lands in a **pending-reconciliation** queue swept by an end-of-day batch.

## API Design

Public interfaces the interviewer wants to see — the terminal API and the bank boundary.

```java
// Driven by the UI / card reader hardware
interface ATM {
  void insertCard(Card card);
  void enterPin(PinBlock pin);          // encrypted block, never raw digits
  void selectOperation(OperationType op);
  Receipt withdraw(Money amount);
  Money   checkBalance();
  void    cancel();
  void    ejectCard();
}

// The bank backend boundary (a network Proxy in practice)
interface BankService {
  AuthResult authorize(CardToken card, PinBlock pin);
  TxnResult  debit(AccountId acct, Money amount, TxnId idempotencyKey);
  void       reverse(TxnId original);   // idempotent
  Balance    balance(AccountId acct);
}

// The physical cash unit
interface CashDispenser {
  DispenseResult dispense(Money amount);   // throws if no exact combination
  boolean canDispense(Money amount);
}
```

The `TxnId` on `debit` is an **idempotency key**: retries after a timeout must not double-debit.

## Data Model

```mermaid
classDiagram
  class ATM {
    -ATMState state
    -Card currentCard
    -CashDispenser dispenser
    -BankService bank
    -TransactionJournal journal
    +insertCard(Card)
    +enterPin(PinBlock)
    +withdraw(Money)
    +setState(ATMState)
  }
  class ATMState {
    <<interface>>
    +insertCard(ATM, Card)
    +enterPin(ATM, PinBlock)
    +selectOperation(ATM, OperationType)
    +cancel(ATM)
  }
  class IdleState
  class HasCardState
  class AuthenticatedState
  class TransactionState
  class DispensingState

  ATMState <|.. IdleState
  ATMState <|.. HasCardState
  ATMState <|.. AuthenticatedState
  ATMState <|.. TransactionState
  ATMState <|.. DispensingState
  ATM o-- ATMState

  class CashDispenser {
    <<interface>>
    +dispense(Money) DispenseResult
  }
  class DenominationHandler {
    <<abstract>>
    -DenominationHandler next
    -int noteValue
    -int available
    +dispense(int remaining, Plan plan)
    +setNext(DenominationHandler)
  }
  CashDispenser <|.. ChainedDispenser
  ChainedDispenser o-- DenominationHandler
  DenominationHandler --> DenominationHandler : next

  class BankService {
    <<interface>>
    +authorize(CardToken, PinBlock)
    +debit(AccountId, Money, TxnId)
    +reverse(TxnId)
  }
  ATM --> BankService
  ATM --> TransactionJournal
  class Card
  class Account
  ATM --> Card
  Account "1" --> "*" Transaction
```

## High-Level Design

Two GoF patterns carry this design; naming them and justifying them is most of the score.

**State pattern** for the session. Each screen the customer can be on is a state object implementing `ATMState`; the `ATM` holds a reference to the current one and delegates every event to it. `IdleState.enterPin()` is a no-op (there is no card yet); `AuthenticatedState.selectOperation()` transitions to `TransactionState`. Adding a "change PIN" flow means adding a state, touching nothing existing — the Open/Closed win. See [Behavioral Patterns II — State](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/).

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> HasCard: insertCard
  HasCard --> Authenticated: enterPin (ok)
  HasCard --> Idle: 3 wrong PINs / eject
  Authenticated --> Transaction: selectOperation
  Transaction --> Dispensing: withdraw authorized
  Dispensing --> Authenticated: dispensed + posted
  Transaction --> Authenticated: balance / cancel
  Authenticated --> Idle: ejectCard / timeout
  Dispensing --> Idle: fault + reverse
```

**Chain of Responsibility** for the cash dispenser. Denominations are ordered high→low (₹2000 → ₹500 → ₹100). Each `DenominationHandler` takes as many of its notes as it can from the remaining amount (bounded by its inventory), subtracts, and passes the rest to `next`. The last handler that leaves a non-zero remainder means "no exact combination" — reject *before* debiting. This replaces a monolithic greedy loop with independently testable, reorderable links, and lets you insert a ₹200 handler without editing the others. See [Chain of Responsibility](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-ii/).

```java
abstract class DenominationHandler {
  protected DenominationHandler next;
  protected final int noteValue;
  protected int available;              // notes in this cassette

  boolean dispense(int remaining, Map<Integer,Integer> plan) {
    int need = remaining / noteValue;
    int take = Math.min(need, available);
    if (take > 0) { plan.put(noteValue, take); remaining -= take * noteValue; }
    if (remaining == 0) return true;
    return next != null && next.dispense(remaining, plan);
  }
}
```

**BankService** is a network **Proxy** (see [Structural Patterns II — Proxy](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-ii/)): the ATM holds a local interface; the proxy handles ISO 8583 encoding, timeouts, and retries. The **TransactionJournal** is an append-only writer used as a write-ahead log. A small **Facade** (the `ATM` object) hides all of this from the UI layer — see [Structural Patterns I — Facade](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/).

## Deep Dives & Bottlenecks

**Atomicity: debit succeeds, dispenser jams.** This is the whole problem. Order matters and there is no perfect ordering, so pick the one whose failure is *recoverable and customer-favorable*:

1. `journal.write(WITHDRAW_START)` — write-ahead, before anything irreversible.
2. `dispenser.canDispense(amount)` — reject early if no exact note combination exists (never debit for an impossible dispense).
3. `bank.debit(acct, amount, txnId)` — authorize and post with an idempotency key.
4. `dispenser.dispense(amount)` — the physical action.
5. On dispense failure → `bank.reverse(txnId)`; `journal.write(REVERSED)`. If the reverse call *also* times out, write `PENDING_REVERSAL` and let the **end-of-day reconciliation** batch settle it against the switch. The customer is never charged for cash they did not receive.

> **Deep dive:** Never dispense before the debit is confirmed — a mid-dispense power loss would give away cash with no record. Debit-then-dispense with guaranteed reversal is the industry norm; the reversal + reconciliation queue is what makes it safe.

**Idempotency under retries.** A `debit` that times out may have actually posted. Retrying with the *same* `TxnId` lets the backend deduplicate. Without it, network jitter double-charges customers — a classic follow-up trap.

**Greedy dispense can fail when a denomination runs out.** Pure high-to-low greedy is not always correct: to dispense ₹300 with the ₹200 cassette empty you need 3×₹100, but a naive greedy that grabbed a ₹200-equivalent first could strand ₹100 it can't make. The chain handles this by having each handler take only whole notes and pass the true remainder down; if the terminal handler returns a remainder, the **whole plan is rejected atomically** — you never dispense a partial amount. For exactness under scarcity, a bounded DP over available counts beats greedy, but greedy-with-rejection is the expected interview answer.

**Concurrent balance updates.** The ATM sees one account, but net-banking or a POS swipe can debit the same balance concurrently. The ATM does *not* own that invariant — the **bank backend** does, via a conditional update (`UPDATE ... WHERE balance >= amount`) or a version check. Say explicitly: the terminal is a thin client; the source of truth and its concurrency control live server-side.

**PIN handling.** Digits are captured in a hardware pin-pad and never reach your object model in the clear; you receive an encrypted PIN block. Model it as an opaque `PinBlock`, and let `authorize` fail-count live on the *card/session*, not on a global.

**Inactivity timeout.** Any state can transition to `Idle` on a timer, which triggers card ejection and context wipe. Model it as a `cancel()`/`timeout()` method on `ATMState` so no state forgets to handle it.

## Trade-offs

| Decision | Option A | Option B | Choose |
| --- | --- | --- | --- |
| Session control flow | State pattern (one class per state) | Procedural `switch` on an enum | **State** — timeouts/cancel handled uniformly, new flows are additive |
| Cash dispensing | Chain of Responsibility per denomination | Single greedy loop | **Chain** — testable links, insert ₹200 without edits |
| Debit vs dispense order | Debit → dispense → reverse-on-fail | Dispense → debit | **Debit-first** — recoverable failure, never gives free cash |
| Exact-change under scarcity | Greedy + atomic reject | DP over counts | **Greedy+reject** for interviews; DP if "always find a combination if one exists" is demanded |
| Bank call on network loss | Decline (fail-closed) | Queue-and-forward offline | **Decline** — offline debit risks un-reconciled loss |

> **Interview tip:** Say "debit before dispense, with guaranteed reversal" out loud early — it signals you've thought about the failure mode that separates a toy design from a real ATM.

> **Pitfall:** Modeling the dispenser as one big greedy function feels fine until the interviewer empties a cassette. The chain makes the failure explicit and the fix (reorder/insert a handler) a one-liner.

## Interview Follow-up Questions

1. **Customer enters three wrong PINs mid-session — what happens?** The fail counter lives on the session/card; on the third failure the `HasCardState` transitions to `Idle`, retaining or ejecting the card per policy, and journals the lockout. The counter must also sync to the backend so the card is blocked across all channels, not just this terminal.

2. **Power is cut mid-dispense — how do you recover?** On reboot, the machine reads the journal, finds `WITHDRAW_START`/`DEBITED` without a matching `DISPENSED`, and reconciles: query the switch, and either confirm the physical dispense via the dispenser's own count or issue a reversal. The write-ahead journal is what makes this recoverable.

3. **How would you add cardless (UPI/QR) withdrawal?** Add an alternate entry state that authenticates via a one-time token instead of `Card`+`PinBlock`. Because auth is already a state transition, the withdraw/dispense path is untouched — evidence the State design paid off.

4. **Two withdrawals hit the same account at once — who wins?** Not the ATM's job. The backend serializes with a conditional/versioned update; the second debit sees insufficient funds or a stale version and is rejected. The terminal just surfaces the decline.

5. **How do you guarantee no double-debit on a network retry?** Idempotency key (`TxnId`) generated once per withdrawal attempt; the backend deduplicates. Retrying the same key is safe; generating a new key per retry is the bug.

6. **The dispenser has notes but can't make the exact amount — what does the user see?** `canDispense` returns false *before* any debit; the UI offers a nearest dispensable amount or asks for a multiple of the smallest available note. No debit ever occurs for an impossible dispense.

7. **What must the audit trail capture and why?** Every state transition and every bank interaction, append-only, written *before* the action. It's the source of truth for reconciliation and for disputes — the journal, not memory, decides what happened.

## Resources

- **Grokking the Object-Oriented Design Interview — ATM chapter** — the canonical class breakdown; good baseline before you add the atomicity depth.
- **Refactoring.Guru — State pattern** — the clearest walkthrough of state-object delegation; maps directly onto the session machine.
- **Refactoring.Guru — Chain of Responsibility** — motivates the dispenser decomposition with reorderable handlers.
- **ISO 8583 overview (Wikipedia)** — the real message format ATMs use to talk to the switch; skim it to speak credibly about `authorize`/`reverse`/idempotency.
- **awesome-low-level-design (GitHub) — ATM solutions** — multiple reference implementations to compare your class boundaries against.
- **"Two Generals" / idempotency write-ups** — background for why the reversal-plus-reconciliation queue exists; grounds the atomicity argument.
