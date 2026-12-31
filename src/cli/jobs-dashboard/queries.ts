// BullMQ 6 Redis layout. Deliberately avoid Queue (initializes metadata),
// QueueEvents and the native getters that can run write-capable scripts.
// EVAL_RO makes the read boundary enforceable by Redis and a read-only ACL.
const lists = ["active", "wait", "paused"] as const;
const sets = ["prioritized", "delayed", "waiting-children", "completed", "failed"] as const;
export const states = [...lists, ...sets];
export type State = (typeof states)[number];

export const summaryFields = [
  "name",
  "timestamp",
  "processedOn",
  "finishedOn",
  "ats",
  "atm",
  "stc",
  "progress",
  "opts",
  "priority",
  "delay",
  "pb",
];
export const privateFields = [
  "data",
  "returnvalue",
  "failedReason",
  "stacktrace",
  "defa",
  "parentKey",
  "deid",
  "rjk",
];

// KEYS contains the state indexes in the order above, then the metadata key.
const totals = `
local totals = {}
for i = 1, ${states.length} do
  totals[i] = redis.call(i <= ${lists.length} and "LLEN" or "ZCARD", KEYS[i])
end
totals[#totals + 1] = redis.call("HEXISTS", KEYS[${states.length + 1}], "paused")
`;
export const counts = totals + "return totals";

// Read the selected queue's counts, page, detail, history and logs at the same
// Redis instant. The four leading arguments select the page and job. Only
// the selected job may include private fields. Filter events inside Redis so
// other jobs' completion results and failure messages never travel with them.
const lastSummary = 4 + summaryFields.length;
export const records =
  totals +
  `
local base, selected, offset, target = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
local size = selected == 0 and 8 or 25
local function record(id, detail)
  local key = base .. id
  if redis.call("TYPE", key).ok ~= "hash" or redis.call("HEXISTS", key, "name") == 0 then return nil end
  local fields = {}
  for i = 5, detail and #ARGV or ${lastSummary} do
    local limit = i <= ${lastSummary} and 4096 or 65536
    if redis.call("HSTRLEN", key, ARGV[i]) > limit then fields[i-4] = "[omitted: size limit]"
    else fields[i-4] = redis.call("HGET", key, ARGV[i]) end
  end
  return fields
end
local page, position = {}, 0
for i = 1, ${states.length} do
  local key = KEYS[i]
  if selected == 0 or selected == i then
    local command = i <= ${lists.length} and "LRANGE" or i >= ${states.indexOf("completed") + 1} and "ZREVRANGE" or "ZRANGE"
    for _, id in ipairs(redis.call(command, key, offset, offset + size - 1)) do
      if #id <= 512 then
        local row = record(id, false)
        if row then table.insert(page, {id, i, row}) end
      end
    end
  end
  if target ~= "" then
    if i <= ${lists.length} then
      if redis.call("LPOS", key, target, "MAXLEN", 10000) then position = i end
    elseif redis.call("ZSCORE", key, target) then position = i end
  end
end
local detail = target ~= "" and record(target, true)
local events, logCount, logs = {}, 0, {}
if detail then
  for _, row in ipairs(redis.call("XREVRANGE", base .. "events", "+", "-", "COUNT", 100)) do
    local fields = row[2]
    local event, id, progress
    for i = 1, #fields, 2 do
      if fields[i] == "jobId" then id = fields[i+1]
      elseif fields[i] == "event" then event = fields[i+1]
      elseif fields[i] == "data" then progress = fields[i+1] end
    end
    if id == target and event and #event < 64 then
      table.insert(events, { row[1], event, event == "progress" and progress and #progress <= 4096 and progress or false })
      if event == "added" then break end
    end
  end
  if #ARGV > ${lastSummary} then
    local key = base .. target .. ":logs"
    logCount = redis.call("LLEN", key)
    for i, line in ipairs(redis.call("LRANGE", key, -40, -1)) do
      logs[i] = #line <= 4096 and line or "[omitted: size limit]"
    end
  end
end
return {totals, page, position, detail or {}, events, logCount, logs}`;
