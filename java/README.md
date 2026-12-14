# Cortad for Java

Cortad Deming judges every conversation your AI has in production. This package sends it each turn:
the request your app served, every model call made while answering, the requests made on the way, who
asked and what they received.

```xml
<dependency>
  <groupId>com.cortad</groupId>
  <artifactId>cortad</artifactId>
  <version>1.1.0</version>
</dependency>
```

In a Spring Boot web app, servlet or WebFlux, that is the whole setup: a turn per request, and every
`RestClient`, `RestTemplate` and `WebClient` made from Boot's builders is watched, which is how Spring AI 1
and 2 and LangChain4j's Spring starter make theirs. A client you make yourself takes one line:

| Client | Line |
|---|---|
| Spring Boot: RestClient, RestTemplate, WebClient from Boot's builders, Spring AI 1 and 2, LangChain4j starter | none |
| Spring RestClient or RestTemplate you build with `new` | `RestClient.builder().requestInterceptor(new RestInterceptor())`, or `restTemplate.getInterceptors().add(new RestInterceptor())` |
| Spring WebClient you build with `create` or `builder` | `WebClient.builder().filter(new ClientFilter())` |
| `java.net.http.HttpClient` | `Cortad.watch(HttpClient.newHttpClient())` |
| LangChain4j, JDK client | `new JdkHttpClientBuilder().httpClientBuilder(Cortad.watch(HttpClient.newBuilder()))` |
| OkHttp | `new OkHttpClient.Builder().addInterceptor(new CortadInterceptor())` |
| openai-java | `OpenAIOkHttpClient.builder().addInterceptor(new CortadInterceptor())` |

`RestInterceptor` and `ClientFilter` are in `com.cortad.spring`, `CortadInterceptor` in `com.cortad.okhttp`.
Apache HttpClient, Jetty's client, Vert.x and the AWS, Azure and Google SDKs have no line yet: their
calls are not seen.

Nothing is kept or sent until `CORTAD_API_KEY` is set. In a servlet app, the request's user principal is
its person with no line; `CortadFilter` runs just inside Spring Security's filter chain, so that is the
user Spring Security authenticated. Where your app knows who signed in some other way, one line after
authentication names them, with plain traits Deming groups people by:

```java
Cortad.identify(user.id(), Map.of("plan", user.plan()));
```

`Cortad.conversation(id)` names the conversation where the request does not. In WebFlux there is no
thread to hold the request, so `CortadWebFilter.identify(id, traits)` and `CortadWebFilter.conversation(id)`
return a `Mono` to put in the chain.

`CORTAD_MASK=health` masks the identifiers a health conversation carries as well, each labelled by its
HIPAA Safe Harbor category; [SECURITY.md](../SECURITY.md) lists them and what they do not find.

`Cortad.hide(patient.fullName())` masks words your app knows, such as the patient's own name, as
`[redacted:hidden]`. It masks these words anywhere in the current request's turn, at most 100 phrases of
200 characters each. Outside a request it does nothing and warns once; mask the text yourself before the
call. It covers the model calls that join the request, wherever in the request you call it, and the words
themselves are never sent. A word a streamed answer splits across two events is not found. In WebFlux,
`CortadWebFilter.hide(...)` returns a `Mono`.

Behind a gateway of your own that sets the signed-in person in a header, name that header in
`CORTAD_USER_HEADER`. That is safe only when all three of these hold; otherwise a client can name any
person it likes:

- the gateway overwrites the header on every request and never appends to it;
- the gateway strips any copy a client sends, including spellings with underscores (`X_User_Id` for
  `X-User-Id`), or your server drops headers with underscores;
- the app cannot be reached except through the gateway.

Nothing else a request carries names a person, and a turn with no person is anonymous.

A call made on a thread you hand work to joins its request through `Cortad.carry(executor)`. Spring
Boot's own executors do it for you, as long as your app has no `TaskDecorator` of its own.

A server never waits on Cortad. A program that exits straight after its last turn, a command line tool
or a function that is frozen when it returns, calls `Cortad.flush(Duration.ofSeconds(5))` first, or the
turn that finished in the last second is lost.

## A call that cannot join its request

openai-java's asynchronous client starts every call on `ForkJoinPool.commonPool()`, which no request can
follow, and Spring AI 2 streams through it. Those calls arrive as a turn of their own: the call, its
answer and what the model said, without the person. A Spring AI 2 `call()` and an openai-java blocking
call join their request.

Words passed to `Cortad.hide` do not reach these calls. Neither do they reach a request's calls past its
64th, or a call made once a held request has been quiet for 10 seconds, as each of those is a turn of its
own too. `CORTAD_MASK=health` still applies to all of them.

## What it does to your app

Nothing it can see. Each request goes through your own client exactly once, as it was given; the
response your code reads is the provider's, byte for byte. No JVM hook, agent or default client is
replaced. The wrapped servlet request and response are the container's own with a copy of the JSON body
the app read and of what it wrote after its first model call. A fault inside Cortad stops that part
watching, says so once on stderr, and your request goes on; a turn Cortad cannot read or send is dropped
and counted, and the thread that sends turns keeps running. Turns are masked, gzipped, signed and sent
from a daemon thread of its own, in batches of 50 turns or 8 MiB, and no request waits for them.

Cortad keeps at most 4 MiB of each call's request and of its response, and 64 MiB of them in all; past
that a call is sent without the rest. Turns it has read to send wait as bytes, one batch at a time.
What a person sends in a JSON body is read only for the conversation id, and a number there that would
not make an id names no conversation.

Two things differ from a bare client, both Java's own:

- A `Cortad.watch` client answers `response.request()` with a request equal to yours, not the same object.
- Spring's `RestClient` and `RestTemplate` keep a request body in memory while any interceptor is
  registered, whichever interceptor it is.

Cortad reads the response's content type and encoding, never a header you send, never the provider key,
never a query string.

Added to each request (`mvn -pl cortad test -Dtest=BudgetTest -Dcortad.budgets=1`),
measured against the same work done without Cortad, with a 128 byte request and a 218 byte response:

| Path | JDK 26 | JDK 17 |
|---|---|---|
| A request served through the filter that calls no model | 58 ns | 86 ns |
| An outbound request outside any request | under 5 ns | under 5 ns |
| An outbound request kept as a step of a turn | 95 ns | 144 ns |
| A model call, keeping its request and response | 0.28 us | 0.37 us |

A response the app closes before its end is judged cut short or whole when the turn is read, off the
app's thread.

## Tested

Java 17.0.21 and 26.0.1, compiled with `--release 17`: the unit tests (`mvn -pl cortad test`), and every
SDK below whole and streamed, over HTTP/1.1, inside one served request, read as the API reads it
(`mvn -pl sdktest -am test -Dtest='*SdkTest' -Dsurefire.failIfNoSpecifiedTests=false`, and `-Pboot3` for the older Boot).
They start `test/serve.mjs`, so `node` must be on the path.

| Framework | SDKs |
|---|---|
| Spring Boot 4.2.0, Spring Framework 7.1.0 | Spring AI 2.1.0, RestClient, RestTemplate, WebClient, LangChain4j 1.24.1 (JDK client and the 1.24.1-beta34 starter), openai-java 4.101.0 on OkHttp 4.12.0, a WebFlux app on Netty |
| Spring Boot 3.5.16, Spring Framework 6.2.19 | Spring AI 1.1.8, RestClient, RestTemplate, WebClient, LangChain4j 1.24.1-beta34 starter, openai-java, a WebFlux app on Netty |

An app with only Spring MVC and Cortad (no WebFlux, Reactor, Netty, OkHttp, Spring AI or LangChain4j),
and one with only WebFlux and Cortad (no servlet API, Tomcat or Spring MVC), each start and are watched
with no line, on both Boot lines.

Also tested, without a framework: `HttpClient` (bytes unchanged, compressed and not, a compressed
stream cut short, a stream cut short and one read to its end, the app's own exceptions, many requests
at once on platform threads, and on virtual threads from JDK 21), OkHttp, masking (2115 strings each against what `js/pii.mjs` makes of it with no
difference, every text, key, body and hidden case in `test/fixtures/health.json` giving what JS gives,
hostile input, any shape of trait), the paths every runtime agrees
on, a key set late, a wrong key, a wrong address, a refused key, a delivery retried after 1, 2, 4 and 8
units, a batch sized in bytes, a fault while reading a turn, a WebClient call cancelled before its
response, a client that went away through a writer, 600 requests on 48 threads each keeping its own
person, conversation, question and step, and the budgets above.

Not covered: Spring Boot 2 and `javax.servlet`, a servlet app without Spring (there is no filter for it),
a request body read through `getReader()`, WebSocket and gRPC clients.
