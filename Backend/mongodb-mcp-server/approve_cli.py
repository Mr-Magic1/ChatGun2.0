"""Out-of-band Human-in-the-Loop (HITL) approval CLI for the Unified Action Firewall.

Supports listing, inspecting, approving, rejecting, auditing, policy listing, and
rolling back MongoDB writes from saved pre-mutation snapshots.
"""
import argparse
import getpass
import json
import sys
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).with_name(".env"))

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from shared import hitl_firewall as hitl  # noqa: E402
from tools import write as write_tools  # noqa: E402


def _print_approval(record: dict) -> None:
    print(f"ID          : {record['approval_id']}")
    print(f"Status      : {record['status']}")
    print(f"Risk        : {record['risk']}")
    print(f"Server      : {record.get('mcp_server', 'mongodb')} (profile: {record.get('profile_id', 'local')})")
    print(f"Operation   : {record['operation']}")
    print(f"Target      : {record['database']}.{record['collection']}")
    if record.get("user_id"):
        print(f"User        : {record['user_id']}")
    if record.get("thread_id"):
        print(f"Thread      : {record['thread_id']}")
    if record.get("correlation_id"):
        print(f"Correlation : {record['correlation_id']}")
    print(f"Snapshot    : {'yes' if record.get('has_snapshot') else 'no'}")
    if record.get("rolled_back_at"):
        print(f"Rolled back : {record['rolled_back_at']}")
    print(f"Created     : {record['created_at']}")
    print(f"Expires     : {record['expires_at']}")
    if record.get("decided_by"):
        print(f"Decided by  : {record['decided_by']} ({record.get('decision_note') or ''})")
    print("Preview     :")
    print(json.dumps(record["preview"], indent=2))
    if record.get("result") is not None:
        print("Result      :")
        print(json.dumps(record["result"], indent=2))


def cmd_list(args: argparse.Namespace) -> int:
    rows = hitl.list_approvals(
        status=args.status,
        limit=args.limit,
        risk=args.risk,
        mcp_server=args.server,
        profile_id=args.profile,
    )
    if not rows:
        print(f"No approvals matching filters (status='{args.status}').")
        return 0
    for r in rows:
        snap = " [SNAP]" if r.get("has_snapshot") else ""
        print(
            f"[{r['risk']:8}] {r['approval_id']}  {r['status']:9}  "
            f"{r.get('mcp_server','mongodb')}/{r.get('profile_id','local'):12}  "
            f"{r['operation']:18} {r['database']}.{r['collection']}{snap}"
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
        confirm = input("CRITICAL operation! Type exact approval ID to approve: ").strip()
        if confirm != args.approval_id:
            print("Aborted — approval NOT granted.")
            return 1
    else:
        confirm = input("Approve this write? Type 'y' or 'YES' to approve: ").strip()
        if confirm.lower() not in {"y", "yes"}:
            print("Aborted — approval NOT granted.")
            return 1

    actor = f"cli:{getpass.getuser()}"
    approved = hitl.decide_approval(args.approval_id, "approved", decided_by=actor, note=args.note)
    print(f"Approved {approved['approval_id']} by {actor}.")

    if not args.execute:
        print(f"Next step: call execute_approved_write(approval_id='{approved['approval_id']}')")
        return 0

    record_server = (record.get("mcp_server") or "mongodb").lower()
    if record_server != "mongodb":
        print(
            f"Approval '{args.approval_id}' belongs to MCP server '{record_server}'. "
            "Use the Approvals UI (POST /api/db/approvals/{id}/approve) to execute non-MongoDB approvals.",
            file=sys.stderr,
        )
        return 1

    claimed = hitl.claim_approved_for_execution(args.approval_id, expected_server="mongodb")
    profile_id = claimed.get("profile_id") or claimed.get("preview", {}).get("profile_id") or "local"
    try:
        snap = write_tools.capture_before_snapshot(
            claimed["operation"], claimed["database"], claimed["collection"], claimed["payload"], profile_id
        )
        if snap is not None:
            before_docs, truncated = snap
            hitl.save_rollback_snapshot(
                approval_id=args.approval_id,
                mcp_server=claimed.get("mcp_server") or "mongodb",
                profile_id=profile_id,
                database=claimed["database"],
                collection=claimed["collection"],
                operation=claimed["operation"],
                before_docs=before_docs,
                after_summary={"preview": claimed.get("preview", {})},
                truncated=truncated,
            )
        result = write_tools.execute_write_operation(
            claimed["operation"], claimed["database"], claimed["collection"], claimed["payload"], profile_id=profile_id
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


def cmd_rollback(args: argparse.Namespace) -> int:
    snap = hitl.get_rollback_snapshot(args.approval_id, include_bson=True)
    if not snap:
        print(f"No rollback snapshot found for '{args.approval_id}'.", file=sys.stderr)
        return 1
    if snap.get("rolled_back_at"):
        print(f"Already rolled back at {snap['rolled_back_at']}.", file=sys.stderr)
        return 1
    snap_server = (snap.get("mcp_server") or "mongodb").lower()
    if snap_server != "mongodb":
        print(
            f"Snapshot '{args.approval_id}' belongs to MCP server '{snap_server}'. "
            "Use the Approvals UI to roll back non-MongoDB snapshots.",
            file=sys.stderr,
        )
        return 1
    print(f"Target   : {snap['profile_id']} -> {snap['database']}.{snap['collection']}")
    print(f"Reverts  : {snap['operation']} ({snap['doc_count']} doc(s), truncated={snap['truncated']})")
    confirm = input("Restore pre-mutation snapshot? Type 'y' or 'YES': ").strip()
    if confirm.lower() not in {"y", "yes"}:
        print("Aborted — rollback NOT executed.")
        return 1
    actor = f"cli:{getpass.getuser()}"
    result = write_tools.restore_from_snapshot(
        operation=snap["operation"],
        db_name=snap["database"],
        coll_name=snap["collection"],
        before_docs=snap["before_docs"],
        profile_id=snap["profile_id"],
    )
    hitl.mark_rollback_done(args.approval_id, actor=actor, result=result)
    print("Rolled back successfully:")
    print(json.dumps(result, indent=2))
    return 0


def cmd_policies(_args: argparse.Namespace) -> int:
    rows = hitl.list_tool_policies()
    if not rows:
        print("No custom firewall policies configured (defaults apply).")
        return 0
    for r in rows:
        print(f"[{r['mode']:8}] #{r['id']}  {r['mcp_server']}/{r['tool_name']}  profile={r['profile_id']}")
    return 0


def cmd_audit(args: argparse.Namespace) -> int:
    entries = hitl.get_audit_log(limit=args.limit, mcp_server=args.server, profile_id=args.profile)
    if not entries:
        print("Audit log is empty.")
        return 0
    print(json.dumps(entries, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="HITL Action Firewall CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_list = sub.add_parser("list", help="List approval requests")
    p_list.add_argument("--status", default="pending", choices=["pending", "approved", "rejected", "executed", "failed", "expired", "all"])
    p_list.add_argument("--risk", default=None)
    p_list.add_argument("--server", default=None)
    p_list.add_argument("--profile", default=None)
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

    p_rb = sub.add_parser("rollback", help="Revert an executed write from its saved snapshot")
    p_rb.add_argument("approval_id")
    p_rb.set_defaults(func=cmd_rollback)

    p_pol = sub.add_parser("policies", help="List Action Firewall tool policies")
    p_pol.set_defaults(func=cmd_policies)

    p_audit = sub.add_parser("audit", help="View recent audit log entries")
    p_audit.add_argument("--server", default=None)
    p_audit.add_argument("--profile", default=None)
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
