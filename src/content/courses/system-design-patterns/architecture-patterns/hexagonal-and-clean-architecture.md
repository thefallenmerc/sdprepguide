---
title: "Hexagonal & Clean Architecture"
description: "Ports and adapters: keeping domain logic independent of frameworks, databases, and transports so it stays testable and swappable."
order: 7
status: complete
chapterType: pattern
difficulty: intermediate
tags: [hexagonal, clean-architecture, ports-adapters, ddd, dependency-inversion]
companies: [ThoughtWorks, Zalando, Zerodha, "Booking.com", Netflix]
---

## What & Why

Most services rot in the same way. Business rules get tangled into the web
framework, SQL statements leak into request handlers, and a Kafka client shows
up in the middle of a pricing calculation. Two years later nobody can test the
core logic without spinning up Postgres, and swapping the message broker means
touching a hundred files. Hexagonal architecture — Alistair Cockburn's name for
"ports and adapters," which Robert Martin later repackaged as Clean
Architecture — exists to stop that rot with one rule.

**The dependency rule: source-code dependencies point inward.** The domain core
(entities and use cases) at the center depends on nothing external. Everything
that touches the outside world — HTTP, SQL, Kafka, Stripe, the filesystem —
lives at the edges and depends on the core, never the reverse. The core does
not `import` the ORM; the ORM adapter `import`s the core's interface.

The payoff is concrete and worth saying out loud in an interview:

- **Testability without infrastructure.** The core is exercised with in-memory
  fakes, so unit tests run in milliseconds with no containers, no network.
- **Swappable I/O.** Postgres → DynamoDB, REST → gRPC, one broker → another
  becomes an edge change; the core is untouched.
- **Delayed decisions.** You can build and test the domain before committing to
  a database or framework — the "the database is a detail" stance.

> **Interview tip:** Frame hexagonal as a *dependency-direction* pattern, not a
> folder-structure pattern. Interviewers who like it are testing whether you
> understand [dependency inversion](/courses/system-design-patterns/lld-and-gof-patterns/solid-principles-in-practice/),
> not whether you can name three layers.

## How It Works

The name "hexagonal" is incidental — the six sides just signal "many ports,"
not exactly six. The mental model is a core with a boundary punched through by
**ports**, and **adapters** plugged into those ports from outside.

```mermaid
flowchart LR
  subgraph Driving["Driving side (primary)"]
    REST[REST Controller]
    CLI[CLI / gRPC]
    Consumer[Kafka Consumer]
  end

  subgraph Core["Domain Core"]
    direction TB
    UC["Use Cases\n(application services)"]
    ENT["Entities\n(business rules)"]
    UC --> ENT
  end

  subgraph Driven["Driven side (secondary)"]
    PG[(Postgres Adapter)]
    Pay[Stripe Adapter]
    Bus[Kafka Producer]
  end

  REST -->|drives| PIn[/Inbound Port/]
  CLI -->|drives| PIn
  Consumer -->|drives| PIn
  PIn --> UC

  UC -->|calls| POut[/Outbound Port/]
  POut -.implemented by.-> PG
  POut -.implemented by.-> Pay
  POut -.implemented by.-> Bus
```

**Ports are interfaces the core owns.** There are two kinds:

- **Inbound (driving) ports** — the use-case API the core exposes to the world.
  `PlaceOrder(cmd)` is an inbound port; a REST controller or a Kafka consumer
  *drives* the core through it.
- **Outbound (driven) ports** — interfaces the core *needs* satisfied. The core
  declares `OrderRepository.Save(order)` or `PaymentGateway.Charge(amount)`; it
  does not know or care that Postgres and Stripe sit behind them.

The critical, easy-to-miss point: **the outbound port interface is defined in
the core, next to the code that uses it — not in the database package.** That
is what inverts the dependency. The adapter package imports the core to
implement the interface; the core never imports the adapter.

**Adapters are the implementations at the edge.** A `PostgresOrderRepository`
implements `OrderRepository`. A `RestOrderController` translates an HTTP request
into an inbound-port call and the result back into an HTTP response. Adapters
are where all the framework-specific, protocol-specific, vendor-specific code is
quarantined.

### The layer map

Clean/Onion architecture draws the same idea as concentric rings. Read it
outside-in but note the dependencies all point *inward*:

```mermaid
flowchart TB
  subgraph L4["Frameworks & Drivers (web, DB, Kafka)"]
    subgraph L3["Interface Adapters (controllers, gateways, presenters)"]
      subgraph L2["Use Cases (application-specific rules)"]
        subgraph L1["Entities (enterprise business rules)"]
          E[" "]
        end
      end
    end
  end
```

| Ring | Contains | Knows about | Changes when |
| --- | --- | --- | --- |
| Entities | Core invariants, value objects | Nothing external | Business rules change |
| Use cases | Orchestration, transactions | Entities + port interfaces | A feature/workflow changes |
| Interface adapters | Controllers, repo impls, DTO mapping | Use cases | Transport or storage changes |
| Frameworks & drivers | Spring, Postgres, Kafka SDKs | Adapters | You swap a tool |

### Where the plumbing lives

- **DTO ↔ domain mapping** happens in the interface-adapter ring. The core
  speaks in domain types (`Money`, `OrderId`); the adapter maps them to/from
  JSON DTOs and ORM rows. This mapping is the "boilerplate tax" people complain
  about — and also the wall that keeps a leaky ORM entity out of your domain.
- **Transactions** are an outbound-port concern. The use case wraps its work in
  a `UnitOfWork`/transaction port so the domain expresses "these writes are
  atomic" without importing `sql.Tx`. A common variant is a transactional
  decorator around the use case in the composition root.
- **The composition root** (main/wiring) is the one place allowed to know
  everything. It constructs concrete adapters and injects them into use cases —
  this is where dependency injection actually happens.

> **Deep dive:** The testing payoff is the whole point. Because use cases depend
> only on port interfaces, a test injects an `InMemoryOrderRepository` and a
> `FakePaymentGateway` and asserts on domain outcomes in-process. You get the
> coverage of an integration test at the speed of a unit test, and you write a
> handful of real adapter tests (Testcontainers) per adapter instead of per
> feature.

## Variations & Alternatives

The hexagonal / onion / Clean family is **the same dependency rule with
different diagrams**. Don't let an interviewer bait you into treating them as
rival architectures — they are re-drawings:

| Flavor | Origin | Emphasis | Same rule? |
| --- | --- | --- | --- |
| Ports & Adapters (Hexagonal) | Cockburn, 2005 | Symmetric driving/driven ports | Yes |
| Onion Architecture | Palermo, 2008 | Concentric domain-centric rings | Yes |
| Clean Architecture | Martin, 2012 | Entities/use-cases/adapters + "screaming" package names | Yes |

Real alternatives — things that make a *different* trade-off:

- **Vertical-slice architecture.** Organize by feature (`Features/PlaceOrder/…`)
  rather than by layer, each slice free to be as thick or thin as it needs. It
  fights the "change one feature, edit six layers" spread and pairs naturally
  with CQRS. Often the pragmatic rival that senior engineers actually reach for.
- **Transaction Script.** For a thin domain (CRUD with a little validation), a
  straight-line procedure per request is honest and cheaper than ports. Fowler's
  own advice: match the pattern to the domain's complexity.
- **Anemic layered (n-tier).** Controller → service → repository with the DB
  entity carried straight through. Fast to start, and fine for glorified CRUD —
  but the dependency points *outward* toward the DB, so it degrades exactly as
  described in the opening.

> **Pitfall:** Hexagonal does not require an ORM-free, framework-free monastery.
> You still use Spring/NestJS/Rails — you just keep them in the outer rings.
> "Clean architecture means no framework" is a misreading that produces
> thousands of lines of hand-rolled plumbing for no benefit.

## Where It Shows Up in Interviews

- **LLD / machine-coding rounds.** Structuring the solution as ports + adapters
  earns explicit design points at many shops (ThoughtWorks, Zalando, and most
  DDD-leaning teams). Even under time pressure, defining a repository *interface*
  the domain owns signals seniority.
- **"How would you swap Postgres for DynamoDB?"** The clean answer is "the
  domain talks to an `OrderRepository` port; I write a second adapter and change
  one line in the composition root." If your answer involves editing use cases,
  the architecture failed.
- **"How do you test the pricing logic without a database?"** Inject an in-memory
  repository. This is the single most common testability follow-up.
- **HLD rounds** touch it obliquely: when asked how a service stays maintainable
  as it grows, or how you'd extract a bounded context into its own service later,
  the port boundary is your extraction seam.

## Trade-offs & Failure Modes

| Concern | Plain layered / n-tier | Hexagonal / Clean |
| --- | --- | --- |
| Dependency direction | Outward, toward the DB | Inward, toward the domain |
| Core unit-testable w/o infra | No — needs a DB | Yes — in-memory fakes |
| Swap DB / broker / transport | Ripples through services | New adapter, core untouched |
| Boilerplate (interfaces, mapping) | Low | Higher (ports, DTO mapping) |
| Onboarding cost | Low | Indirection to learn |
| Best fit | Thin/CRUD domains | Rich domains, long-lived services |

The honest failure modes:

- **Mapping boilerplate and indirection.** Every port is an interface; every
  boundary crossing is a mapping. For a rich domain this pays off; for a CRUD
  app it is pure ceremony. Knowing *when not to* is the senior signal.
- **The anemic domain model.** If entities become bags of getters/setters and
  all logic drifts into use-case "services," you have layered code wearing a
  hexagonal costume. Behavior belongs *on* the entities.
- **Over-abstraction for one implementation.** A port with exactly one adapter
  that will never have a second (e.g. wrapping your logger behind a `LogPort`)
  adds indirection with no optionality. Abstract at the boundaries you expect to
  vary.
- **Leaky ports.** An `OrderRepository` that returns an ORM-annotated entity, or
  a port typed as `Task<IQueryable<T>>`, drags database concepts into the core
  and quietly re-couples it. Ports should speak the domain's language only.
- **Too many layers for too little.** The classic junior mistake: four rings and
  three DTOs to insert a row. Match investment to domain complexity.

> **Interview tip:** When you present hexagonal, immediately name the cost
> ("mapping boilerplate, and it's overkill for CRUD") before the interviewer
> does. Volunteering the trade-off is what separates a staff answer from a
> pattern-parroting one.

## Interview Follow-up Questions

**Where do database transactions live if the core can't import `sql.Tx`?**
Behind an outbound port — a `UnitOfWork` or transaction-manager interface the
core calls. The concrete adapter owns the real transaction; often it's applied
as a decorator around the use case in the composition root, so the domain just
declares atomicity intent.

**How do you write an adapter for a message bus — is it inbound or outbound?**
Both directions exist. A Kafka *consumer* is a driving (inbound) adapter: it
receives a message and calls an inbound port, exactly like an HTTP controller. A
Kafka *producer* is a driven (outbound) adapter behind an `EventPublisher` port
the core calls. The core is unaware either is Kafka.

**How do you keep ORM/entity annotations out of the core?**
Use separate persistence models. The adapter maps between the domain entity and
a database row/ORM entity. It costs mapping code but prevents lazy-loading,
`@Entity`, and schema concerns from leaking inward. If you share one class, you
have coupled the domain to the ORM.

**When would you *not* use hexagonal?**
Thin domains — CRUD services, simple ETL, glue code — where a Transaction Script
or plain layered design is cheaper and just as maintainable. The pattern earns
its boilerplate only when business rules are rich enough that testability and
swappability matter.

**Isn't this just dependency injection with extra steps?**
DI is the *mechanism* (injecting a concrete adapter into the use case);
hexagonal is the *rule* about which direction the dependency must point and
where the interface is defined. You can have DI pointing the wrong way (service
depends on a concrete repo). Hexagonal insists the interface lives in the core.

**How does this help when you later split the service into microservices?**
Ports are natural extraction seams. A bounded context already talking to the
rest of the system through interfaces can be lifted out: replace the in-process
adapter with a network adapter (gRPC/HTTP) implementing the same port. The core
doesn't notice.

**Where does validation go — in the controller or the domain?**
Split it. Syntactic/format validation (is this a valid JSON, is the field
present) belongs in the inbound adapter. Business-invariant validation (is this
order allowed given the customer's credit) belongs in entities/use cases, so it
holds no matter which adapter drives the core.

**How do you avoid the "one adapter forever" over-abstraction?**
Only introduce a port where you genuinely expect variation or need the test
seam. A logger or config reader with a single permanent implementation usually
doesn't need a port — call it directly from the outer ring. Abstract at
boundaries that vary (storage, payment, transport), not everywhere.

## Resources

- [Alistair Cockburn — Hexagonal Architecture (the original)](https://alistair.cockburn.us/hexagonal-architecture/) —
  the source; read it for the driving/driven-port framing that later diagrams
  blur.
- [Robert C. Martin — The Clean Architecture](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html) —
  the canonical "dependency rule" post; short, and the one interviewers quote.
- [Herberto Graça — Explicit Architecture (DDD, Hexagonal, Onion, Clean, CQRS all reconciled)](https://herbertograca.com/2017/11/16/explicit-architecture-01-ddd-hexagonal-onion-clean-cqrs-how-i-put-it-all-together/) —
  the single best synthesis showing these are one idea; the mega-diagram is
  worth studying.
- [Netflix Tech Blog — Ready for changes with Hexagonal Architecture](https://netflixtechblog.com/ready-for-changes-with-hexagonal-architecture-b315ec967749) —
  a real production case study of ports/adapters at scale, not a toy example.
- [Jimmy Bogard — Vertical Slice Architecture](https://www.jimmybogard.com/vertical-slice-architecture/) —
  the strongest articulation of the pragmatic rival; read it to answer "why not
  just organize by feature?"
- [Martin Fowler — Transaction Script vs Domain Model (PoEAA)](https://martinfowler.com/eaaCatalog/transactionScript.html) —
  grounds the "when is this overkill?" judgment that makes your answer senior.
