import type { ReactNode } from "react";

import { Link } from "@prinpo/stack/react";
import { ArrowRight, ArrowUpRight, CheckCircle2, ChevronRight, Play, Workflow } from "lucide-react";
import { useEffect, useState } from "react";

import type { DemoStep, Node } from "../lib/model";

import demo from "../.content/demo.json";
import { guideLocation, init, notes, repository, version } from "../lib/guides";
import { Module } from "./diagram";
import { CopyButton } from "./layout";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "./ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "./ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";

function codeToken(token: Node, key: number): ReactNode {
  if (typeof token === "string") return token;
  return (
    <span key={key} className={token.className}>
      {token.children.map(codeToken)}
    </span>
  );
}

const steps: DemoStep[] = demo;
function Demo() {
  const [step, setStep] = useState(0);
  const [message, setMessage] = useState("hello stack");
  const [sent, setSent] = useState("hello stack");
  const [phase, setPhase] = useState(3);
  const [error, setError] = useState("");
  const running = phase < 3;
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => {
      setPhase(phase + 1);
      setStep(Math.min(phase + 1, 2));
    }, 500);
    return () => clearTimeout(timer);
  }, [running, phase]);
  return (
    <section className="demo" aria-label="Interactive formatMessage example">
      <div className="demo-top">
        <h2>
          <Workflow size={19} />
          formatMessage
        </h2>
        <Badge variant="secondary">Synthetic data</Badge>
      </div>
      <Tabs value={step} onValueChange={(value) => setStep(Number(value))} className="gap-0">
        <div className="board">
          <div className="wires" data-phase={phase} aria-hidden="true">
            <i />
            <i />
          </div>
          <TabsList aria-label="Explore the job" variant="diagram">
            {steps.map(({ name, detail }, index) => (
              <TabsTrigger key={name} value={index} data-running={index === phase}>
                <Module step={index} />
                <strong>{name}</strong>
                <span>{detail}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="console">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const text = message.trim();
              if (!text || text.length > 1000) {
                setStep(0);
                setError(text ? "Use at most 1,000 characters." : "Enter a message.");
                return;
              }
              setError("");
              setStep(0);
              setPhase(0);
              setSent(text);
            }}
          >
            <FieldGroup>
              <Field data-invalid={!!error}>
                <FieldLabel htmlFor="message">Message</FieldLabel>
                <InputGroup className="h-12">
                  <InputGroupInput
                    id="message"
                    aria-invalid={!!error}
                    aria-describedby={error ? "validation" : undefined}
                    value={message}
                    onChange={(event) => {
                      setMessage(event.target.value);
                      setError("");
                    }}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton type="submit" variant="default" size="sm" disabled={running}>
                      <Play data-icon="inline-start" />
                      {running ? "Running…" : "Run job"}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
                {error && <FieldError id="validation">{error}</FieldError>}
              </Field>
            </FieldGroup>
          </form>
          <div className="result" role="status">
            <span>
              {running ? (
                steps[phase].name
              ) : error ? (
                "Validation failed"
              ) : (
                <>
                  <CheckCircle2 size={16} />
                  Result
                </>
              )}
            </span>
            <code>
              {running
                ? ["Validating…", "Queued…", "Formatting…"][phase]
                : error
                  ? "Job not sent"
                  : JSON.stringify({ text: sent.toUpperCase(), length: sent.length })}
            </code>
          </div>
        </div>
        {steps.map(({ description, guide, file, code }, index) => (
          <TabsContent value={index} key={file}>
            <div className="explain">
              <div>
                <p>{description}</p>
                <Link {...guideLocation("/docs/" + guide.split("#")[0])} hash={guide.split("#")[1]}>
                  Read the guide <ArrowRight size={15} />
                </Link>
              </div>
              <div className="example-code">
                <a
                  href={repository + "/blob/v" + version + "/examples/fullstack/src/server/" + file}
                >
                  {file} <ArrowUpRight size={14} />
                </a>
                <pre tabIndex={0}>
                  <code>{code.map(codeToken)}</code>
                </pre>
              </div>
            </div>
          </TabsContent>
        ))}
      </Tabs>
      <p className="demo-note">Simulated in your browser. No message is sent to a server.</p>
    </section>
  );
}

export function Home() {
  return (
    <main className="frame" id="main">
      <section className="hero">
        <a className="release" href={notes}>
          <Badge variant="secondary">v{version}</Badge>Release notes
          <ChevronRight size={14} />
        </a>
        <h1>
          One Bun app. <br />
          From route to <em>worker.</em>
        </h1>
        <p>
          Stack brings React, typed Elysia APIs and background jobs together in one TypeScript
          project.
        </p>
        <div className="actions">
          <Button
            size="action"
            nativeButton={false}
            render={<Link {...guideLocation("/docs/cli")} hash="initialize-a-project" />}
          >
            Get started
            <ArrowRight data-icon="inline-end" />
          </Button>
          <CopyButton command value={init} />
        </div>
      </section>
      <Demo />
      <section className="more">
        <h2>Start with the parts you need.</h2>
        <div>
          {[
            ["frontend", "Build a frontend", "Connect React to file-based TanStack Router routes."],
            [
              "backend",
              "Add a typed API",
              "Define an Elysia route and call it from the browser with Eden.",
            ],
            ["jobs", "Run a worker", "Define a BullMQ job, submit it and inspect its progress."],
          ].map(([slug, title, summary]) => (
            <Link key={slug} {...guideLocation("/docs/" + slug)}>
              <strong>
                {title}
                <ArrowUpRight size={18} />
              </strong>
              <p>{summary}</p>
            </Link>
          ))}
        </div>
      </section>
    </main>
  );
}
