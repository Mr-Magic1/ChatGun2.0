"""Out-of-band Human-in-the-Loop (HITL) approval CLI for local MongoDB MCP writes.

This script cannot be bypassed by an MCP client that lacks native elicitation:
there is no MCP tool that can mark a queued write as `approved`. Only a human
running this CLI in a terminal can approve pending modifications.
"""
import argparse
import getpass
import json
import sys
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).with_name(".env"))

import hitl  # noqa: E402
from tools import write as write_tools  # noqa: E402


def _print_approval(record: dict) -> None:
    print(f"ID         : {record['approval_id']}")
    print(f"Status     : {record['status']}")
    print(f"Risk       : {record['risk']}")
    print(f"Operation  : {record['operation']}")
    print(f"Target     : {record['database']}.{record['collection']}")
    print(f"Created    : {record['created_at']}")
    print(f"Expires    : {record['expires_at']}")
    if record.get("decided_by"):
        print(f"Decided by : {record['decided_by']} ({record.get('decision_note') or ''})")
    print("Preview    :")
    print(json.dumps(record["preview"], indent=2))
    if record.get("result") is not None:
        print("Result     :")
        print(json.dumps(record["result"], indent=2))


def cmd_list(args: argparse.Namespace) -> int:
    rows = hitl.list_approvals(status=args.status, limit=args.limit)
    if not rows:
        print(f"No approvals with status '{args.status}'.")
        return 0
    for r in rows:
        print(
            f"[{r['risk']:8}] {r['approval_id']}  {r['status']:9}  "
            f"{r['operation']:18} {r['database']}.{r['collection']}  (exp {r['expires_at']})"
        )
    return 0


def cmd_show(args: argparse.Namespace) -> int:
    record = hitl.get_approval(args.approval_id, include_payload=False)
    if not record:
        print(f"Approval '{args.approval_id}' not found.", file=sys.stderr)
        return 1
    _print_approval(record)
    return 0


def cmd_approve(args: argparse.Namespace) -> int:
    record = hitl.get_approval(args.approval_id, include_payload=False)
    if not record:
        print(f"Approval '{args.approval_id}' not found.", file=sys.stderr)
        return 1
    _print_approval(record)
    print()

    if record["status"] != "pending":
        print(f"Cannot approve: current status is '{record['status']}'.", file=sys.stderr)
        return 1

    if record["risk"] == "CRITICAL":
        confirm = input("CRITICAL operation! Type DELETE/DROP or exact approval ID to approve: ").strip()
        if confirm != args.approval_id:
            print("Aborted — approval NOT granted.")
            return 1
    else:
        confirm = input("Approve this MongoDB write? Type 'y' or 'YES' to approve: ").strip()
        if confirm.lower() not in {"y", "yes"}:
            print("Aborted — approval NOT granted.")
            return 1

    actor = f"cli:{getpass.getuser()}"
    approved = hitl.decide_approval(args.approval_id, "approved", decided_by=actor, note=args.note)
    print(f"Approved {approved['approval_id']} by {actor}.")

    if not args.execute:
        print(f"Next step: call execute_approved_write(approval_id='{approved['approval_id']}') in your MCP client.")
        return 0

    claimed = hitl.claim_approved_for_execution(args.approval_id)
    try:
        result = write_tools.execute_write_operation(
            claimed["operation"], claimed["database"], claimed["collection"], claimed["payload"]
        )
        hitl.mark_execution_result(args.approval_id, ok=True, result=result, actor=actor)
        print("Executed successfully:")
        print(json.dumps(result, indent=2))
        return 0
    except Exception as exc:
        hitl.mark_execution_result(args.approval_id, ok=False, result={"error": str(exc)}, actor=actor)
        print(f"Execution failed: {exc}", file=sys.stderr)
        return 1


def cmd_reject(args: argparse.Namespace) -> int:
    actor = f"cli:{getpass.getuser()}"
    rejected = hitl.decide_approval(args.approval_id, "rejected", decided_by=actor, note=args.note)
    print(f"Rejected {rejected['approval_id']} by {actor}.")
    return 0


def cmd_audit(args: argparse.Namespace) -> int:
    entries = hitl.get_audit_log(limit=args.limit)
    if not entries:
        print("Audit log is empty.")
        return 0
    print(json.dumps(entries, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="HITL approval CLI for local MongoDB MCP server")
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="List approval requests")
    p_list.add_argument("--status", default="pending", choices=["pending", "approved", "rejected", "executed", "failed", "expired", "all"])
    p_list.add_argument("--limit", type=int, default=50)
    p_list.set_defaults(func=cmd_list)

    p_show = sub.add_parser("show", help="Show details/preview for an approval ID")
    p_show.add_argument("approval_id")
    p_show.set_defaults(func=cmd_show)

    p_approve = sub.add_parser("approve", help="Interactively approve a pending write")
    p_approve.add_argument("approval_id")
    p_approve.add_argument("--execute", action="store_true", help="Also execute immediately after approval")
    p_approve.add_argument("--note", default="")
    p_approve.set_defaults(func=cmd_approve)

    p_reject = sub.add_parser("reject", help="Reject a pending write")
    p_reject.add_argument("approval_id")
    p_reject.add_argument("--note", default="")
    p_reject.set_defaults(func=cmd_reject)

    p_audit = sub.add_parser("audit", help="View recent audit log entries")
    p_audit.add_argument("--limit", type=int, default=25)
    p_audit.set_defaults(func=cmd_audit)

    args = parser.parse_args()
    try:
        return args.func(args)
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
