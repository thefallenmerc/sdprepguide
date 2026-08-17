---
title: "LLD: Splitwise"
description: "Expense sharing done right: pluggable split strategies, an immutable ledger, exact-money arithmetic, and the debt-simplification graph algorithm."
order: 14
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, strategy-pattern, factory-pattern, graph, money, machine-coding]
companies: [Flipkart, CRED, Swiggy, Navi, Uber]
---

## Problem Statement

Design the core of an expense-sharing app (Splitwise). A user records an expense they paid for, splits it among a set of participants using one of several split rules, and the system continuously answers *"who owes whom, and how much?"*. On top of that, it can **simplify** a tangled web of debts down to the minimum number of transfers, and record **settlements** when people actually pay each other back.

This is a machine-coding favourite because it forces two separate design muscles: an **open-for-extension split model** (Strategy + Factory) and a **graph algorithm** (debt minimisation) — plus the perennial trap of doing money math in floating point.

> **Interview tip:** Open by separating the *ledger* (immutable facts: "Alice paid 900, split 3 ways") from *balances* (a derived view). Interviewers love when you refuse to mutate a single "balance" number as the source of truth.

## Functional Requirements

- Register users; create groups; add a user to a group.
- Add an expense: a payer, an amount, participants, and a **split type** — `EQUAL`, `EXACT`, `PERCENT` (and, as an extension, `SHARES` / `ADJUSTMENT`).
- Validate splits: exact splits must sum to the total; percentages must sum to 100.
- Query balances: net balance for one user, and pairwise "A owes B" balances within a group.
- Record a **settle-up** payment (A pays B some amount).
- **Simplify debts** for a group: emit the minimum-ish set of transfers that zeroes everyone out.
- Show expense history (audit trail).

## Non-Functional Requirements

- **Money correctness above all.** No floating-point drift: store amounts as integer minor units (paise/cents). Rounding must be deterministic and the residual paisa must be assigned to a specific participant so splits always sum back to the total.
- **Extensible split types** without touching existing code (Open/Closed Principle) — adding `SHARES` should be a new class, not a new `if` branch.
- Balance reads are frequent; expense writes are less frequent but must stay auditable.
- Single-process, in-memory model for the interview; note the seams where a DB and locks would slot in.

## Capacity Estimation

This is LLD, so "capacity" means **object counts, algorithmic cost, and concurrency**, not QPS.

- **Group size:** typical 2–50 members; a trip group rarely exceeds ~50.
- **Balance representation:** a pairwise map is `O(n²)` in the worst case — for `n = 50` that is 2,450 ordered pairs, trivially small. Prefer storing **net balance per user** (`O(n)`), and derive pairwise views on demand.
- **Expenses:** thousands per active group over its lifetime. Since the ledger is immutable and append-only, recomputing net balances is `O(E · p)` where `p` = participants per expense. For 10k expenses × 5 participants = 50k additions — sub-millisecond. So we *can* recompute from the ledger; we cache net balances for speed.
- **Simplification cost:** the greedy min-cash-flow algorithm below is `O(n² )`-ish (each of up to `n` transfers scans for max creditor/debtor). For `n = 50` that is a few thousand operations — negligible.
- **Concurrency unit:** the lock granularity is the **group**. Two expenses added to the *same* group must serialise their balance updates; different groups are independent.

## API Design

Language-agnostic, Java-flavoured public surface:

```java
// Facade over the domain
interface ExpenseService {
    Expense addExpense(String groupId, String paidByUserId,
                       Money amount, List<Split> splits, SplitType type);
    Money getNetBalance(String groupId, String userId);          // + = owed to you
    Map<UserId, Money> getPairwiseBalances(String groupId, String userId);
    Settlement settle(String groupId, String fromUserId,
                      String toUserId, Money amount);
    List<Transfer> simplifyDebts(String groupId);                // minimised transfers
    List<Expense> history(String groupId);
}

// The extension seam
interface SplitStrategy {
    List<Split> computeSplits(Money total, List<Participant> participants,
                              SplitInput input);   // validates + distributes remainder
}
```

`Money` is a value object (amount in minor units + currency), never a `double`.

## Data Model

```mermaid
classDiagram
    class User { +String id +String name +String email }
    class Group { +String id +String name +List~User~ members +addExpense() }
    class Expense {
        +String id
        +User paidBy
        +Money amount
        +SplitType type
        +List~Split~ splits
        +Instant createdAt
    }
    class Split { +User user +Money owed }
    class Money { +long minorUnits +Currency currency +add() +negate() }
    class BalanceSheet {
        -Map~UserId,Money~ net
        +applyExpense(Expense)
        +netOf(UserId) Money
    }
    class Settlement { +User from +User to +Money amount +Instant at }

    class SplitStrategy { <<interface>> +computeSplits() List~Split~ }
    class EqualSplit
    class ExactSplit
    class PercentSplit
    class SplitFactory { +of(SplitType) SplitStrategy }
    class DebtSimplifier { +minimize(BalanceSheet) List~Transfer~ }
    class SplitType { <<enumeration>> EQUAL EXACT PERCENT SHARES }

    Group "1" *-- "many" Expense
    Group "1" *-- "1" BalanceSheet
    Expense "1" *-- "many" Split
    Expense --> Money
    SplitStrategy <|.. EqualSplit
    SplitStrategy <|.. ExactSplit
    SplitStrategy <|.. PercentSplit
    SplitFactory ..> SplitStrategy
    Group ..> DebtSimplifier
```

**Ledger vs derived state:** `Expense` objects are immutable facts. `BalanceSheet.net` is a *cache* of `Σ(paid) − Σ(owed)` per user; it can always be rebuilt by replaying the expense list. That is what makes edits, audits, and multi-currency later feasible.

## High-Level Design

The design is two cooperating subsystems.

**1. Split computation — Strategy + Factory.** Each split rule is a `SplitStrategy`. `EqualSplit` divides evenly and hands the leftover paisa to the first participant; `ExactSplit` validates the sum equals the total; `PercentSplit` validates percentages sum to 100 then converts to money with remainder handling. A `SplitFactory` maps a `SplitType` enum to the right strategy, so `ExpenseService` never branches on type. Adding `SHARES` = one new class + one factory entry. This is the textbook **Strategy** pattern — see [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) — with a **Factory** ([Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/)) selecting it.

**2. Balance tracking + simplification.** When an expense is added, `BalanceSheet.applyExpense` credits the payer their full outlay and debits each participant their share, all as net deltas. `getPairwiseBalances` derives directed edges from net balances on demand. `DebtSimplifier` runs the min-cash-flow algorithm over the net balances.

```mermaid
sequenceDiagram
    actor Alice
    participant ES as ExpenseService
    participant F as SplitFactory
    participant S as EqualSplit
    participant BS as BalanceSheet
    Alice->>ES: addExpense(grp, Alice, 900, [A,B,C], EQUAL)
    ES->>F: of(EQUAL)
    F-->>ES: EqualSplit
    ES->>S: computeSplits(900, [A,B,C])
    S-->>ES: [A:300, B:300, C:300]
    ES->>BS: applyExpense(payer=Alice, splits)
    Note over BS: net: Alice +600, B -300, C -300
    BS-->>ES: ok
    ES-->>Alice: Expense#e1
```

## Deep Dives & Bottlenecks

### The debt-simplification algorithm (the star)

Given net balances (`+` = is owed, `−` = owes), we want the fewest transfers that settle everyone. The classic solution is **greedy min-cash-flow**:

```java
List<Transfer> minimize(Map<User, Money> net) {
    MaxHeap creditors = heapOf(net > 0);  // by amount
    MaxHeap debtors   = heapOf(net < 0);  // by |amount|
    List<Transfer> out = new ArrayList<>();
    while (!creditors.isEmpty() && !debtors.isEmpty()) {
        var c = creditors.pop();          // largest creditor
        var d = debtors.pop();            // largest debtor
        long amt = min(c.amount, d.amount);
        out.add(new Transfer(d.user, c.user, amt));
        if (c.amount > amt) creditors.push(c.minus(amt));
        if (d.amount > amt) debtors.push(d.minus(amt));
    }
    return out;
}
```

Each iteration zeroes out at least one person, so it terminates in at most `n − 1` transfers — a real improvement over the naive `O(n²)` edges.

> **Deep dive:** Greedy is *not* provably optimal. Finding the true minimum number of transfers is **NP-hard** (it reduces to a subset-sum / partition style problem — you'd want to detect groups whose balances net to zero and settle them internally). Say this out loud. Greedy gives at most `n−1` transfers, which is excellent in practice and what real interviewers expect; the exact optimum needs exponential subset enumeration.

> **Pitfall:** Simplification **destroys pairwise provenance**. After simplifying, "Bob pays Carol 300" may appear even though Bob never shared an expense with Carol — the debt was re-routed. Splitwise gates this behind an explicit "simplify debts" toggle precisely because some users find re-routed debts confusing. Mention that the immutable ledger still holds the true history.

### Money arithmetic and the leftover paisa

Split ₹100 three ways: 33.33 each leaves 0.01 unassigned. **Never** use `double`. Work in minor units: `10000 paise / 3 = 3333` with remainder `1`. Distribute the remainder deterministically — e.g. give the extra paisa to participants in index order until it's exhausted, so `[3334, 3333, 3333]` sums back to exactly 10000. Encapsulate this in `Money` / the strategy so no caller can reintroduce drift. This is Fowler's **Money pattern**.

### Concurrency

Two expenses hitting the same group race on `BalanceSheet.net`. In-process: guard per-group updates with a lock (`synchronized` on the group, or a `ConcurrentHashMap<GroupId, Lock>`). Because balances are derived, an alternative is to append to the ledger under a lightweight append-lock and mark net balances dirty for lazy recompute. Across processes this becomes a row lock / optimistic version on the group's balance row.

### Extension points

- New split type → new `SplitStrategy` (OCP honoured).
- **Notifications** on expense-added → an Observer/listener list on `ExpenseService`.
- **Multi-currency** → `Money` carries currency; balances become `Map<Currency, Money>` per user, converted at settle time using a stored FX rate.

## Trade-offs

| Decision | Option A | Option B | Choice & why |
|---|---|---|---|
| Balance storage | Store net balances (fast reads, lossy) | Recompute from ledger (auditable, slower) | **Ledger is source of truth; net balances cached** — best of both |
| Split selection | `if/switch` on type | Strategy + Factory | **Strategy** — new types don't touch old code (OCP) |
| Money type | `double`/`BigDecimal` | Integer minor units | **Integer minor units** — no drift, explicit rounding |
| Debt settle | True minimum transfers | Greedy min-cash-flow | **Greedy** — `≤ n−1` transfers, exact optimum is NP-hard |
| Simplify default | Always simplify | Opt-in per group | **Opt-in** — re-routed debts surprise users |
| Balance shape | Pairwise `O(n²)` map | Net `O(n)` + derive pairs | **Net per user** — smaller, still answers pairwise |

## Interview Follow-up Questions

1. **How do you handle concurrent expense additions to one group?** Serialise balance updates per group with a group-scoped lock; since balances are derived from an append-only ledger, an even simpler model is to append under a short lock and recompute net balances lazily. Different groups never contend.

2. **How would you edit or delete a past expense?** Don't mutate — append a *reversing* entry (or mark the expense void) and recompute net balances from the ledger. This keeps the audit trail intact and makes "who changed what" answerable.

3. **Multi-currency groups?** `Money` carries a currency; a user's balance becomes a map keyed by currency. Convert only at settle time using a recorded FX rate so historical expenses stay in their original currency.

4. **Why is minimum-transaction settlement hard?** The general minimum is NP-hard (partition-like: find subsets that net to zero and settle them independently). Greedy max-creditor/max-debtor gives ≤ n−1 transfers and is what's expected.

5. **How do you avoid floating-point bugs?** Integers in minor units end-to-end; deterministic remainder distribution so splits always reconstruct the total; `Money` is the only place arithmetic happens.

6. **Add recurring expenses (rent every month).** A `RecurringExpense` template + a scheduler that materialises real `Expense` ledger entries on each period — the split logic is unchanged.

7. **Where do notifications fit?** An Observer list on the service fires "expense added"/"you were paid" events, decoupled from balance math — see [Behavioral Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/).

8. **Simplify changes who-owes-whom — is that OK?** Only behind an explicit toggle; the immutable ledger preserves the real history even when the *display* shows re-routed transfers.

## Resources

- **GeeksforGeeks — "Minimize Cash Flow among friends"** — the exact greedy max-heap algorithm this problem is built on, with a worked example.
- **Splitwise blog — "Making debts simple"** — how the real product frames simplify-debts and why it's opt-in; good for the UX-vs-correctness discussion.
- **Martin Fowler — *Patterns of Enterprise Application Architecture*, the Money pattern** — the canonical argument for value-object money and integer arithmetic.
- **awesome-low-level-design (ashishps1) — Splitwise solution** — reference class layout with Strategy-based splits to compare against yours.
- **Refactoring.Guru — Strategy & Factory Method** — clean pattern refreshers if the split-selection design needs justifying in the room.
- **"Why floating point is bad for money" (any solid Java `BigDecimal`/minor-units write-up)** — ammunition for the rounding deep dive.
