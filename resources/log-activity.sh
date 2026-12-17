#!/bin/bash
# claude-term activity logger.
#
# Installed as a global Claude Code hook (UserPromptSubmit / PostToolUse / Stop /
# SessionStart / SessionEnd). Each invocation appends ONE heartbeat line to
# ~/.claude/activity-hours/<YYYY-MM>.jsonl. claude-term's "activity hours"
# overview turns those beats into engaged time per ticket per day.
#
# A beat records what the agent worked on, not just where the session started:
# the repo a tool touched and its branch, the subagent, ticket keys a Jira, PR or
# git call named, and the session's tickets in the ai-commander tracker.
#
# Design rules: must be FAST (PostToolUse fires on every tool: one jq, no git)
# and FAIL-SAFE (always exit 0 so a logging hiccup never blocks the session).

input=$(cat)
command -v jq >/dev/null 2>&1 || exit 0

# Line 1: fields bash needs, \x1f-separated (a non-blank IFS keeps empty fields).
# Line 2: the beat as JSON without its closing brace. Line 3: the log month.
# shellcheck disable=SC2016
program='
def s: if type == "string" then . else "" end;
def clean: s | gsub("[[:cntrl:]]"; " ");
def keys_in: [scan("\\b[A-Z][A-Z0-9]{1,9}-[0-9]{1,6}\\b")] | unique | if length > 6 then [] else . end;
def unquote: sub("^[\"'"'"']"; "") | sub("[\"'"'"']$"; "");
def out: .tool_response | if type == "string" then . elif . == null then "" else tojson end;
(.hook_event_name | s) as $ev
| (.tool_name | s) as $tool
| (.tool_input | if type == "object" then . else {} end) as $in
| ($in.command | s) as $cmd
| (if $ev != "PostToolUse" then ""
   else (($in.file_path // $in.notebook_path // $in.path) | s) as $p
   | if $p != "" then $p
     elif $tool == "Bash" then
       ([($cmd | capture("^\\s*cd\\s+(?<d>\"[^\"]*\"|'"'"'[^'"'"']*'"'"'|[^\\s;&|]+)")),
         ($cmd | capture("\\bgit\\s+-C\\s+(?<d>\"[^\"]*\"|'"'"'[^'"'"']*'"'"'|[^\\s;&|]+)"))]
        | first | .d // "") | unquote
     else "" end
   end) as $target
| (if $ev == "UserPromptSubmit" then [(.prompt | s | keys_in), "turn"]
   elif $ev != "PostToolUse" then [[], ""]
   elif ($tool | test("atlassian"; "i")) and ($tool | test("JiraIssue")) and ($tool | test("search"; "i") | not) then
     [(($in.issueIdOrKey // $in.issueKey) | s) as $k | (if $k != "" then [$k] else (out | keys_in) end),
      (if $tool | test("__(add|create|edit|transition|update)") then "act" else "turn" end)]
   elif ($tool | test("bitbucket"; "i")) and ($tool | test("__list_") | not) then
     [(out | keys_in), (if $tool | test("__(create|update|reply|resolve|edit)") then "act" else "turn" end)]
   elif $tool == "Bash" and ($cmd | test("\\bgh\\s+pr\\s+(view|checkout|create|merge|comment|review|edit|diff|checks)\\b")) then
     [(($cmd + " " + out) | keys_in),
      (if $cmd | test("\\bgh\\s+pr\\s+(checkout|create|merge|comment|review|edit)\\b") then "act" else "turn" end)]
   elif $tool == "Bash" and ($cmd | test("\\bgit\\b[^|;&]*\\b(checkout|switch|push|worktree\\s+add)\\b|worktrack\\.mjs\\s+track\\b")) then
     [($cmd | keys_in), "act"]
   else [[], ""] end) as [$refs, $kind]
| ([$ev, (.cwd // .workspace.current_dir), (.session_id | s), $target] | map(clean) | join("\u001f")),
  ({ts: (now | floor), event: $ev, session: (.session_id | s), cwd: ((.cwd // .workspace.current_dir) | s)}
   + (if (.agent_id | s) != "" then {agent: .agent_id} else {} end)
   + (if $tool != "" then {tool: $tool} else {} end)
   + (if ($refs | length) > 0 then {refs: $refs, kind: $kind} else {} end)
   | tojson | .[:-1]),
  (now | strflocaltime("%Y-%m"))
'

{
    IFS=$'\x1f' read -r event cwd session target
    read -r head
    read -r month
} < <(printf '%s' "$input" | jq -r "$program" 2>/dev/null)
[ -n "$head" ] && [ -n "$month" ] || exit 0
[ -z "$cwd" ] && cwd="$PWD"

case $target in
    "") ;;
    "~" | "~/"*) target="$HOME${target#\~}" ;;
    /*) ;;
    *) target="$cwd/$target" ;;
esac
[ -n "$target" ] && [ ! -d "$target" ] && target=${target%/*}

# The repo holding a folder and its branch, read from .git/HEAD (no git process;
# a worktree's .git file points at its own HEAD).
find_repo() {
    local d=$1 gitdir line head_ref
    repo="" branch=""
    while [ -n "$d" ]; do
        if [ -e "$d/.git" ]; then
            gitdir="$d/.git"
            if [ -f "$gitdir" ]; then
                read -r line < "$gitdir"
                gitdir=${line#gitdir: }
                case $gitdir in /*) ;; *) gitdir="$d/$gitdir" ;; esac
            fi
            head_ref=""
            read -r head_ref < "$gitdir/HEAD" 2>/dev/null
            case $head_ref in
                "ref: refs/heads/"*) branch=${head_ref#ref: refs/heads/} ;;
                "") ;;
                *) branch=HEAD ;;
            esac
            repo=$d
            return
        fi
        [ "${d%/*}" = "$d" ] && return
        d=${d%/*}
    done
}

# A target outside any repo (scratch files, settings) says nothing about the
# work: log the session folder's branch instead.
[ -n "$target" ] && find_repo "$target"
[ -z "$repo" ] && target="" && find_repo "$cwd"

esc() {
    local v=${1//\\/\\\\}
    v=${v//\"/\\\"}
    printf '%s' "${v//[[:cntrl:]]/}"
}

line="$head"
[ -n "$target" ] && line="$line,\"dir\":\"$(esc "$repo")\""
line="$line,\"branch\":\"$(esc "$branch")\""

# The ai-commander tracker's tickets for this session, once per turn.
case $event in
    UserPromptSubmit | Stop)
        track="$HOME/.ai-commander/sessions/$session.json"
        if [[ $session =~ ^[A-Za-z0-9-]+$ ]] && [ -f "$track" ]; then
            line="$line$(jq -r '",\"tracked\":" + ([.tickets[]? | select(.detached | not) | .key] | tojson)
                + ",\"left\":" + ([.tickets[]? | select(.detached) | .key] | tojson)' "$track" 2>/dev/null)"
        fi
        ;;
esac

log_dir="$HOME/.claude/activity-hours"
[ -d "$log_dir" ] || mkdir -p "$log_dir" 2>/dev/null
printf '%s}\n' "$line" >> "$log_dir/$month.jsonl" 2>/dev/null

exit 0
