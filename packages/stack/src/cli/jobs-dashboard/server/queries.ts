import { pageSize, sampleSize } from "../pagination";

// BullMQ 6 Redis layout. Deliberately avoid Queue (initializes metadata),
// QueueEvents and the native getters that can run write-capable scripts.
// EVAL_RO makes the read boundary enforceable by Redis and a read-only ACL.
const lists = ["active", "wait", "paused"] as const;
const sets = ["prioritized", "delayed", "waiting-children", "completed", "failed"] as const;
// A held job stays in BullMQ's delayed index, so native cleanup and
// promotion still work. BullMQ reserves 12 low bits for intra-ms ordering.
export const holdUntil = Date.UTC(2099, 0, 1);
export const holdScore = holdUntil * 4096;
export const states = [...lists, ...sets] as const;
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
// BullMQ takes ordinary waiting jobs from the tail, including under LIFO.
const totals = `
local base = ARGV[1]
local totals = {}
for i = 1, ${states.length} do
  totals[i] = redis.call(i <= ${lists.length} and "LLEN" or "ZCARD", KEYS[i])
end
totals[#totals + 1] = redis.call("HEXISTS", KEYS[${states.length + 1}], "paused")
local nextId = redis.call("LRANGE", KEYS[${states.indexOf("wait") + 1}], -1, -1)[1]
if nextId and #nextId <= 512 then
  local key = base .. nextId
  if redis.call("TYPE", key).ok == "hash" and redis.call("HSTRLEN", key, "timestamp") <= 16 then
    local timestamp = tonumber(redis.call("HGET", key, "timestamp"))
    if timestamp and timestamp > 0 and timestamp < 8640000000000000 then totals[#totals + 1] = timestamp end
  end
end
`;
export const counts = totals + "return totals";

// BullMQ scores each retained outcome by finishedOn. Count the whole range
// without scanning jobs, and read only processedOn for the newest 50 attempts.
export const bucketCount = 30;
const activity = `
local completed, failed = KEYS[${states.indexOf("completed") + 1}], KEYS[${states.indexOf("failed") + 1}]
local now, width = tonumber(ARGV[5]), tonumber(ARGV[6])
local first = now + 1 - ${bucketCount} * width
local buckets, durations, recent = {}, {}, {}
if redis.acl_check_cmd("ZCOUNT", completed, 0, 0) and redis.acl_check_cmd("ZCOUNT", failed, 0, 0) then
  for start = first, now, width do
    local last = start + width - 1
    table.insert(buckets, {redis.call("ZCOUNT", completed, start, last), redis.call("ZCOUNT", failed, start, last)})
  end
end
for _, key in ipairs({completed, failed}) do
  local rows = redis.call("ZRANGE", key, now, first, "BYSCORE", "REV", "LIMIT", 0, 50, "WITHSCORES")
  for i = 1, #rows, 2 do
    table.insert(recent, {id = rows[i], finished = tonumber(rows[i + 1])})
  end
end
table.sort(recent, function(a, b) return a.finished > b.finished end)
for i = 1, math.min(50, #recent) do
  local job = recent[i]
  if #job.id <= 512 then
    local key = base .. job.id
    if redis.call("TYPE", key).ok == "hash" and redis.call("HSTRLEN", key, "processedOn") <= 16 then
      local started = tonumber(redis.call("HGET", key, "processedOn"))
      if started and started > 0 and started <= job.finished then
        table.insert(durations, job.finished - started)
      end
    end
  end
end
`;

// Read the selected queue's counts, activity, page, detail, history and logs at
// the same Redis instant. Seven leading arguments select the page, job and range. Only
// the selected job may include private fields. Filter events inside Redis so
// other jobs' completion results and failure messages never travel with them.
const lastSummary = 7 + summaryFields.length;
export const records =
  totals +
  `
local selected, offset, target = tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
local size = selected == 0 and ${sampleSize} or ${pageSize}
local function record(id, detail, state)
  local key = base .. id
  if redis.call("TYPE", key).ok ~= "hash" or redis.call("HEXISTS", key, "name") == 0 then return nil end
  local fields = {}
  for i = 8, detail and #ARGV or ${lastSummary} do
    local limit = i <= ${lastSummary} and 4096 or 65536
    if redis.call("HSTRLEN", key, ARGV[i]) > limit then fields[i-7] = "[omitted: size limit]"
    else fields[i-7] = redis.call("HGET", key, ARGV[i]) end
  end
  if state == ${states.indexOf("delayed") + 1} then
    fields[#fields + 1] = tonumber(redis.call("ZSCORE", KEYS[state], id)) == ${holdScore} and "held" or false
  end
  return fields
end
local page, position = {}, 0
local start, intervalTotal = tonumber(ARGV[7]), false
for i = 1, ${states.length} do
  local key = KEYS[i]
  if selected == 0 or selected == i then
    local command = i <= ${lists.length} and "LRANGE" or i >= ${states.indexOf("completed") + 1} and "ZREVRANGE" or "ZRANGE"
    local ids
    if ARGV[7] == "holds" then
      ids = redis.call("ZRANGE", key, "${holdScore}", "${holdScore}", "BYSCORE", "LIMIT", offset, size)
    elseif start then
      local last = start + tonumber(ARGV[6]) - 1
      ids = redis.call("ZRANGE", key, last, start, "BYSCORE", "REV", "LIMIT", offset, size)
      intervalTotal = redis.call("ZCOUNT", key, start, last)
    else
      ids = redis.call(command, key, offset, offset + size - 1)
    end
    for _, id in ipairs(ids) do
      if #id <= 512 then
        local row = record(id, false, i)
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
local delayed = KEYS[${states.indexOf("delayed") + 1}]
local heldCount = 0
if redis.acl_check_cmd("ZCOUNT", delayed, 0, 0) then
  heldCount = redis.call("ZCOUNT", delayed, "${holdScore}", "${holdScore}")
end
local detail = target ~= "" and record(target, true, position)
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
${activity}
return {totals, page, position, detail or {}, events, logCount, logs, buckets, durations, intervalTotal, heldCount}`;

// BullMQ 6 stores scheduler IDs and their next timestamps in the repeat index.
// Fetch a bounded metadata projection, never the template data or options.
export const schedules = `
local key = KEYS[1]
local entries = redis.call("ZRANGE", key, 0, 49, "WITHSCORES")
local rows = {}
for i = 1, #entries, 2 do
  local id = entries[i]
  if #id <= 512 then
    local hash = key .. ":" .. id
    if redis.call("TYPE", hash).ok == "hash" then
      local row = {id, entries[i+1]}
      for _, field in ipairs({"name", "every", "pattern", "tz", "ic", "limit"}) do
        if redis.call("HSTRLEN", hash, field) <= 512 then
          table.insert(row, redis.call("HGET", hash, field))
        else
          table.insert(row, false)
        end
      end
      table.insert(rows, row)
    end
  end
end
return {redis.call("ZCARD", key), rows}`;
