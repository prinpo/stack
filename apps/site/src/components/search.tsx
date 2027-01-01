import { useNavigate } from "@prinpo/stack/react";
import { useState } from "react";

import index from "../.content/search.json";
import { guideLocation } from "../lib/guides";
import { findSections } from "../lib/search";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "./ui/command";

export default function SearchDialog({ close }: { close: () => void }) {
  const [query, setQuery] = useState("");
  const navigate = useNavigate();
  const results = findSections(index, query);
  return (
    <CommandDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Search Stack docs"
      description="Choose a guide or section."
      className="sm:max-w-xl"
    >
      <Command shouldFilter={false} label="Search documentation">
        <CommandInput
          autoFocus
          value={query}
          onValueChange={setQuery}
          placeholder="Search guides, commands and code…"
        />
        <CommandList>
          <CommandEmpty>No sections found. Try a shorter search.</CommandEmpty>
          <CommandGroup heading={query ? "Matching sections" : "Guides"}>
            {results.map((item) => (
              <CommandItem
                key={item.path}
                value={item.path}
                onSelect={() => {
                  const [path, hash] = item.path.split("#");
                  close();
                  void navigate({ ...guideLocation(path), hash });
                }}
              >
                <span>
                  {item.heading}
                  <small className="block text-muted-foreground">{item.label}</small>
                </span>
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
