---
title: "LLD: Library Management System"
description: "Model titles vs copies, borrow/return/reserve with due dates and fines, and notify waiting members with Observer."
order: 13
status: complete
chapterType: problem
difficulty: intermediate
tags: [lld, ood, catalog, strategy-pattern, observer-pattern]
companies: [Amazon, Oracle, "TCS", Walmart, Microsoft]
---

## Problem Statement

Design the software for a **library**: members search a catalog, borrow physical books, return them (on time or late, incurring a fine), and reserve titles that are currently all checked out — getting notified when a copy frees up. Different member types (student, faculty, guest) get different borrowing limits and loan periods.

The single most important modeling decision — and the one interviewers use to separate juniors from seniors — is the **book title vs. physical copy** distinction. Get that wrong and every downstream concept (loans, fines, reservations, availability) is built on sand. Beyond modeling, this problem exercises **Strategy** (pluggable fine and limit policies) and **Observer** (reservation-available notifications).

## Functional Requirements

- **Search** the catalog by title, author, subject, or ISBN.
- **Borrow** a specific copy; enforce per-member borrow limits and loan periods.
- **Return** a copy; compute a **fine** if overdue.
- **Renew** a loan if no one has reserved the title.
- **Reserve** a title when all copies are out; **notify** the member when a copy becomes available and hold it for a window.
- **Member management**: register members with a type that carries its own limits.
- **Librarian** operations: add/remove titles and copies, collect fines.

## Non-Functional Requirements

- **Correct title/copy separation** — a `BookItem` (physical copy, barcoded) is what you lend; a `Book` (title/ISBN) is what you catalog and search. Loans reference copies; reservations reference titles.
- **Extensible policies** — new member types, fine schedules, and limits must be addable without editing existing logic (Open/Closed).
- **Notification decoupling** — the lending flow must not know *how* a member is reached (email/SMS/push).
- **Consistency** — the last available copy must never be lent to two members at once.

## Capacity Estimation

"Scale & Constraints" for LLD = object counts, concurrency, and index choices.

- **Objects**: ~100k titles, ~300k copies (avg 3 copies/title), ~10k members. All fit comfortably in memory for a coding round; call out that a real system persists to a DB and these become tables.
- **Search index**: naive full scan of 100k titles per query is wasteful. Maintain inverted maps — `Map<String, Set<Book>>` keyed by author, subject, and title tokens — so search is a hash lookup, not an O(n) scan. Note that a production build would use a search engine (Elasticsearch) instead.
- **Concurrency**: the contended resource is a single title's set of available copies and its reservation queue. Two librarians (or two self-service kiosks) issuing the last copy simultaneously is the race to handle — a per-title lock or an atomic copy-status transition. See [optimistic vs pessimistic locking](/courses/system-design-patterns/concurrency-patterns/optimistic-vs-pessimistic-locking/).
- **Reservation hold window**: when a copy frees, the front-of-queue member holds it for, say, 48 hours before it rolls to the next member — a timer/expiry per reservation.

## API Design

```java
interface Catalog {
  List<Book> search(SearchQuery q);          // by title/author/subject/ISBN
  void addBook(Book title);
  void addCopy(BookItem copy);
}

interface LendingService {
  Loan   checkout(String barcode, String memberId);   // borrow a specific copy
  Fine   returnItem(String barcode);                   // returns fine if overdue
  Loan   renew(String loanId);                         // fails if reserved
}

interface ReservationService {
  Reservation reserve(String isbn, String memberId);   // when all copies out
  void        cancel(String reservationId);
  // internally: on return, notify front-of-queue observer
}

interface FinePolicy {                                 // Strategy
  Money computeFine(Loan loan, LocalDate returnedOn);
}

interface BorrowingPolicy {                            // Strategy per member type
  int maxBooks();
  int loanDays();
}
```

## Data Model

```mermaid
classDiagram
  class Book {
    -String isbn
    -String title
    -String author
    -String subject
  }
  class BookItem {
    -String barcode
    -CopyStatus status
    -Rack rack
  }
  Book "1" --> "*" BookItem : has copies

  class Member {
    -String id
    -BorrowingPolicy policy
    -List~Loan~ activeLoans
    +update(Reservation)  // Observer
  }
  class Loan {
    -BookItem item
    -Member member
    -LocalDate dueDate
    -LocalDate returnedOn
  }
  Member "1" --> "*" Loan
  BookItem "1" --> "0..1" Loan

  class Reservation {
    -Book title
    -Member member
    -ReservationStatus status
    -Instant holdExpiresAt
  }
  Book "1" --> "*" Reservation : queue

  class FinePolicy {
    <<interface>>
    +computeFine(Loan, LocalDate) Money
  }
  class BorrowingPolicy {
    <<interface>>
    +maxBooks() int
    +loanDays() int
  }
  FinePolicy <|.. FlatDailyFine
  FinePolicy <|.. TieredFine
  BorrowingPolicy <|.. StudentPolicy
  BorrowingPolicy <|.. FacultyPolicy
  Member --> BorrowingPolicy

  class Subject {
    <<interface>>
    +register(Observer)
    +notifyObservers()
  }
  Subject <|.. ReservationQueue
  Member ..|> Observer

  class Library {
    +checkout()
    +returnItem()
    +reserve()
  }
  Library --> Catalog
  Library --> LendingService
  Library --> ReservationService

  class CopyStatus {
    <<enumeration>>
    AVAILABLE
    LOANED
    RESERVED_HOLD
    LOST
  }
```

## High-Level Design

**The title/copy split is the backbone.** `Book` holds bibliographic identity (ISBN, title, author, subject) — one row per title, and what search returns. `BookItem` is a physical, barcoded object with a `CopyStatus` and a shelf location — one row per copy, and what `checkout`/`returnItem` operate on. A `Loan` points at a `BookItem` (you lend a specific copy). A `Reservation` points at a `Book` (you don't care *which* copy, just that the title frees up). Conflating them means you can't answer "how many copies are out?" or "reserve the title, not a copy" — the two questions interviewers always ask.

**Strategy for fines and limits.** Fine rules differ (flat ₹5/day, tiered, waived for faculty) and member limits differ (student: 5 books/14 days; faculty: 20 books/60 days). Both are `Strategy` interfaces injected into the member/loan, so adding a "senior citizen" policy is a new class, not an `if` branch. See [Behavioral Patterns I — Strategy](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/).

**Observer for reservation-available.** The `ReservationQueue` for a title is a `Subject`; members holding reservations are `Observer`s. When a copy is returned and a reservation is waiting, the queue notifies the front-of-queue member. The lending flow doesn't know whether that becomes an email, SMS, or push — a `NotificationService` observer decides. See [Behavioral Patterns I — Observer](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/).

```mermaid
sequenceDiagram
  participant M2 as Member (returning)
  participant L as LendingService
  participant Q as ReservationQueue (Subject)
  participant M1 as Member (front of queue, Observer)
  M2->>L: returnItem(barcode)
  L->>L: mark copy AVAILABLE, compute fine
  L->>Q: onCopyFreed(isbn)
  alt reservation waiting
    Q->>Q: mark copy RESERVED_HOLD, set holdExpiresAt
    Q-->>M1: notify(available, 48h hold)
  else no reservation
    Q->>Q: leave copy AVAILABLE
  end
```

A `Library` **Facade** ([Structural Patterns I](/courses/system-design-patterns/lld-and-gof-patterns/structural-patterns-i/)) wraps `Catalog`, `LendingService`, and `ReservationService` behind one surface. Member types could be a `Factory` ([Creational Patterns](/courses/system-design-patterns/lld-and-gof-patterns/creational-patterns/)) that wires the right `BorrowingPolicy`.

```java
Fine returnItem(String barcode) {
  BookItem item = catalog.findByBarcode(barcode);
  Loan loan = item.getLoan();
  Money amount = loan.member.policy /* ... */ ;
  Fine fine = finePolicy.computeFine(loan, today());
  item.setStatus(CopyStatus.AVAILABLE);
  reservationQueue.onCopyFreed(item.getIsbn());  // Observer fan-out
  return fine;
}
```

## Deep Dives & Bottlenecks

**Reservation queue semantics.** When a copy is returned to a title with a non-empty reservation queue, the copy is **not** put back in the general pool — it enters `RESERVED_HOLD` for the front-of-queue member with a `holdExpiresAt`. If they don't collect it within the window, a sweeper expires the hold and re-runs `onCopyFreed`, rolling to the next member (or releasing to `AVAILABLE` if the queue drains). This is a small state machine per reservation: `WAITING → NOTIFIED(hold) → FULFILLED | EXPIRED`.

**Concurrency: two librarians, one last copy.** The only correct-critical race. Model each copy's `status` as the atomic transition point: checkout is `compareAndSet(AVAILABLE → LOANED)`. Under a lock or a versioned update, exactly one checkout wins; the loser sees `AVAILABLE→LOANED` fail and reports "no copies available, would you like to reserve?" Do **not** guard on a title-level integer counter of available copies — decrement-then-assign has a lost-update window; transition the specific copy's status instead.

> **Deep dive:** Reserve on the *copy's* status transition, not a title counter. The counter is a derived read model; the copy status is the source of truth and the natural lock granularity.

**Renew vs. reserve interaction.** A renewal must fail if the title has a waiting reservation — otherwise a borrower could starve the queue indefinitely. `renew` checks `reservationQueue.hasWaiting(isbn)` before extending the due date.

**Anemic vs. rich domain model.** You can put `computeFine` on `Loan` (rich) or in a `FineService` (transaction script). For an interview, prefer behavior on the domain object *when the behavior is intrinsic* (a loan knows if it's overdue) but pull **pluggable policy** out into Strategy objects (the *rate* varies). This hybrid is what senior candidates reach for. See [domain model vs transaction script](/courses/system-design-patterns/lld-and-gof-patterns/behavioral-patterns-i/) framing.

**Fine calculation edge cases.** Grace periods, per-day vs. per-week accrual, caps (fine never exceeds book replacement cost), and forgiveness — all belong in the `FinePolicy` strategy, none in the return flow. That's the extensibility payoff.

## Trade-offs

| Decision | Option A | Option B | Choose |
| --- | --- | --- | --- |
| Book modeling | Title (`Book`) + Copy (`BookItem`) split | Single `Book` with a count | **Split** — enables per-copy status, loans, and title-level reservations |
| Fine & limit rules | Strategy objects | Subclass per member type with hardcoded rules | **Strategy** — rules vary independently of member type; avoids class explosion |
| Notify on availability | Observer + NotificationService | Poll / direct call from return flow | **Observer** — lending stays ignorant of delivery channel |
| Checkout concurrency | Atomic copy-status CAS / per-title lock | Decrement an available-count integer | **Copy-status transition** — no lost-update window |
| Search | In-memory inverted maps | Linear scan | **Inverted maps** for the round; ES in production |
| Domain logic placement | Rich objects + Strategy for variation | Fully anemic + services | **Hybrid** — intrinsic behavior on objects, varying policy in Strategy |

> **Interview tip:** Lead with "a `Book` is a title, a `BookItem` is a physical copy" before writing any class. It immediately signals you know the trap, and every later question (reservations, availability, fines) falls out cleanly.

> **Pitfall:** Tracking availability as a single integer per title invites a lost-update bug and can't represent "copy #3 is on hold for member X." Status-per-copy is both correct and more expressive.

## Interview Follow-up Questions

1. **Support multiple branches with inter-branch transfers.** Add a `Branch` that owns `BookItem`s; a copy's home branch and current branch differ during a transfer. Reservations become branch-aware (satisfy from any branch, or prefer local). Search still keys on `Book`; availability aggregates copies across branches.

2. **Add e-books, which have no physical scarcity.** Introduce a `DigitalItem` with a licensed-concurrency limit instead of discrete copies. Lending becomes "acquire one of N licenses"; reservations queue on license availability. The Strategy/Observer machinery is unchanged — only the "copy" abstraction differs.

3. **Where do barcode/RFID scanners plug in?** At the `LendingService` boundary — the scanner produces a `barcode` string that maps to a `BookItem`. Keep hardware behind an interface (`ItemScanner`) so the domain never depends on a device SDK.

4. **How do you keep the reservation waitlist fair?** FIFO queue per title with timestamps; on availability, notify strictly in order with a bounded hold window and automatic roll-forward on expiry. Optionally weight by member type, but state the fairness rule explicitly.

5. **A member returns a book late but the title is now reserved — what happens?** Compute the fine as usual, then route the freed copy into `RESERVED_HOLD` for the front-of-queue member rather than back to the pool. Late return and reservation fulfillment are independent concerns handled in sequence.

6. **Implement fine forgiveness / waivers.** Add a `WaiverPolicy` (or a decorating `FinePolicy`) that zeroes or discounts under conditions (first offense, faculty, disputed). Because fines are already a Strategy, this composes without touching the return flow.

7. **How do limits get enforced at checkout?** `checkout` consults the member's `BorrowingPolicy.maxBooks()` against `activeLoans.size()` and rejects if at the cap — the policy object is the single source of the rule, so student vs. faculty differences need no branching in the service.

## Resources

- **Grokking the Object-Oriented Design Interview — Library Management** — the reference class model; a solid baseline to extend with the concurrency and reservation-state depth here.
- **Martin Fowler — "AnemicDomainModel"** — the essay behind the rich-vs-anemic trade-off; helps you defend where behavior lives.
- **Refactoring.Guru — Strategy** — clarifies why fine/limit rules become injected objects rather than subclasses.
- **Refactoring.Guru — Observer** — maps directly onto the reservation-available notification fan-out.
- **awesome-low-level-design (GitHub) — Library Management solutions** — multiple implementations to sanity-check your class boundaries.
- **Effective Java — favor composition over inheritance** — grounds the "policy object over member-type subclass" decision.
