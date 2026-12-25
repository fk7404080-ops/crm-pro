from __future__ import annotations

import json
import unittest
from datetime import date

from crm_pro.analytics import PipelineAnalytics
from crm_pro.data_structures import (
    AVLTree,
    FifoQueue,
    HashTable,
    LRUCache,
    PriorityQueue,
    Trie,
    merge_sort,
)
from crm_pro.errors import ConflictError, ForbiddenError, ValidationError
from crm_pro.security import PasswordHasher, PasswordPolicy, csv_safe
from crm_pro.storage import InMemoryStorage
from crm_pro.tenancy import TenantRegistry

DEMO_PW = "demopass123"

class TestDataStructuresAndSecurity(unittest.TestCase):
    def test_hash_table_missing_key_membership(self) -> None:
        ht: HashTable[str, int] = HashTable()
        ht.put("a@b.com", 1)
        self.assertIn("a@b.com", ht)
        self.assertNotIn("missing@b.com", ht)
        self.assertIsNone(ht.get("missing@b.com"))

    def test_avl_trie_queues_lru_sort(self) -> None:
        avl: AVLTree[str, int] = AVLTree()
        for k, v in [("charlie", 3), ("alpha", 1), ("bravo", 2)]:
            avl.insert(k, v)
        self.assertEqual(avl.values(), [1, 2, 3])

        trie = Trie()
        trie.insert("sara@crm.com", "Sara")
        trie.insert("sam@crm.com", "Sam")
        self.assertEqual(len(trie.search_prefix("sa")), 2)

        fifo: FifoQueue[str] = FifoQueue()
        fifo.enqueue("first")
        fifo.enqueue("second")
        self.assertEqual(fifo.dequeue(), "first")

        pq: PriorityQueue[str] = PriorityQueue(priority=lambda s: len(s))
        pq.push("a")
        pq.push("longest")
        self.assertEqual(pq.pop(), "longest")

        lru = LRUCache(2)
        lru.put("k1", 1)
        lru.put("k2", 2)
        self.assertEqual(lru.get("k1"), 1)
        lru.put("k3", 3)
        self.assertIsNone(lru.get("k2"))
        self.assertEqual(lru.get("k1"), 1)

        self.assertEqual(merge_sort([3, 1, 2]), [1, 2, 3])

    def test_password_hashing_and_policy(self) -> None:
        hashed = PasswordHasher.hash("StrongPass123")
        self.assertTrue(hashed.startswith("$argon2id$"))
        self.assertTrue(PasswordHasher.verify(hashed, "StrongPass123"))
        self.assertFalse(PasswordHasher.verify(hashed, "WrongPass123"))
        with self.assertRaises(ValidationError):
            PasswordPolicy.check("short1")
        with self.assertRaises(ValidationError):
            PasswordPolicy.check("onlylettersonly")

    def test_csv_formula_escaping(self) -> None:
        self.assertEqual(csv_safe("=SUM(A1:A2)"), "'=SUM(A1:A2)")
        self.assertEqual(csv_safe("+cmd"), "'+cmd")
        self.assertEqual(csv_safe("\tcmd"), "'\tcmd")
        self.assertEqual(csv_safe("\r=cmd"), "'\r=cmd")
        self.assertEqual(csv_safe("normal"), "normal")

class TestRBACMultiTenancyAndAssignments(unittest.TestCase):
    def setUp(self) -> None:
        self.registry = TenantRegistry(operator_email="admin@crm.com")
        self.platform_owner = self.registry.ensure_platform_owner(DEMO_PW)
        self.registry.open_demo_businesses(DEMO_PW)
        self.ali = self.registry.login("ali@crm.com", DEMO_PW)
        self.sara = self.registry.login("sara@crm.com", DEMO_PW)
        self.bilal = self.registry.login("bilal@crm.com", DEMO_PW)
        self.zain = self.registry.login("zain@apex.com", DEMO_PW)
        self.t_demo = self.registry.get(self.ali.business_id)
        self.t_apex = self.registry.get(self.zain.business_id)
        assert self.t_demo is not None and self.t_apex is not None

    def test_three_role_authentication_and_overview_privacy(self) -> None:
        self.assertTrue(self.platform_owner.is_platform_owner)
        self.assertTrue(self.ali.is_owner)
        self.assertTrue(self.sara.is_employee)

        overview = self.registry.platform_overview()
        self.assertEqual(len(overview), 2)
        blob = json.dumps(overview)
        self.assertNotIn("password_hash", blob)
        self.assertNotIn("scrypt$", blob)
        self.assertNotIn("noah@nakatomi.com", blob)

    def test_multi_tenant_isolation(self) -> None:
        demo_names = {l.name for l in self.t_demo.workspace.pipeline.visible_to(self.ali)}
        apex_names = {l.name for l in self.t_apex.workspace.pipeline.visible_to(self.zain)}
        self.assertIn("Jordan Black", demo_names)
        self.assertNotIn("Omar Tariq", demo_names)
        self.assertEqual(apex_names, {"Omar Tariq"})

    def test_employee_record_isolation_and_assignment_rbac(self) -> None:
        sara_leads = {l.id for l in self.t_demo.workspace.pipeline.visible_to(self.sara)}
        bilal_leads = {l.id for l in self.t_demo.workspace.pipeline.visible_to(self.bilal)}
        self.assertTrue(sara_leads)
        self.assertTrue(bilal_leads)
        self.assertEqual(sara_leads & bilal_leads, set())

        bilal_lead = next(l for l in self.t_demo.workspace.pipeline.all() if l.assigned_to == self.bilal.id)
        with self.assertRaises(ForbiddenError):
            self.t_demo.workspace.pipeline.require_visible(bilal_lead.id, self.sara)
        with self.assertRaises(ForbiddenError):
            self.t_demo.workspace.pipeline.move(bilal_lead.id, "Won", self.sara)
        with self.assertRaises(ForbiddenError):
            self.t_demo.workspace.pipeline.assign(bilal_lead.id, self.sara.id, self.sara)

        self.t_demo.workspace.pipeline.assign(bilal_lead.id, self.sara.id, self.ali)
        self.assertEqual(bilal_lead.assigned_to, self.sara.id)
        self.assertIn(bilal_lead.id, {l.id for l in self.t_demo.workspace.pipeline.visible_to(self.sara)})

        self.t_demo.workspace.pipeline.assign(bilal_lead.id, None, self.ali)
        self.assertIsNone(bilal_lead.assigned_to)

    def test_employee_customer_and_invoice_isolation(self) -> None:
        sara_contacts = {c.id for c in self.t_demo.workspace.contacts.visible_to(self.sara)}
        bilal_contacts = {c.id for c in self.t_demo.workspace.contacts.visible_to(self.bilal)}
        self.assertTrue(sara_contacts)
        self.assertTrue(bilal_contacts)
        self.assertEqual(sara_contacts & bilal_contacts, set())

        inv = self.t_demo.workspace.invoices.all()[0]
        with self.assertRaises(ForbiddenError):
            self.t_demo.workspace.invoices.update_status(inv.id, "paid", self.bilal)

    def test_invitations_and_duplicate_email_guard(self) -> None:
        with self.assertRaises(ConflictError):
            self.t_demo.crm.create_invitation(self.ali, "Dup", "sara@crm.com")
        inv = self.t_demo.crm.create_invitation(
            self.ali, "Nadia", "nadia@crm.com", {"can_view_reports": True}
        )
        member = self.t_demo.crm.accept_invitation(inv.token, "SecurePass123")
        self.assertTrue(member.is_employee)
        self.assertTrue(member.has_permission("can_view_reports"))
        with self.assertRaises(ValidationError):
            self.t_demo.crm.accept_invitation(inv.token, "AnotherPass123")

    def test_password_reset_and_session_revocation(self) -> None:
        self.registry.register_session("sid-sara-1", self.sara, "127.0.0.1", "TestAgent")
        rec = self.registry.request_password_reset("sara@crm.com")
        assert rec is not None
        self.registry.complete_password_reset(rec.token, "NewStrong999", "NewStrong999")
        self.assertNotIn("sid-sara-1", self.registry.active_sessions)
        with self.assertRaises(ForbiddenError):
            self.registry.login("sara@crm.com", DEMO_PW)
        self.assertEqual(self.registry.login("sara@crm.com", "NewStrong999").id, self.sara.id)
        with self.assertRaises(ValidationError):
            self.registry.complete_password_reset(rec.token, "ThirdStrong99", "ThirdStrong99")

    def test_business_suspension_blocks_login_and_revokes_sessions(self) -> None:
        self.registry.register_session("sid-ali", self.ali, "127.0.0.1", "UA")
        self.registry.set_subscription(self.t_demo.business.id, status="suspended")
        self.assertNotIn("sid-ali", self.registry.active_sessions)
        with self.assertRaises(ForbiddenError):
            self.registry.login("ali@crm.com", DEMO_PW)
        self.registry.set_subscription(self.t_demo.business.id, status="active")
        self.assertEqual(self.registry.login("ali@crm.com", DEMO_PW).id, self.ali.id)

    def test_soft_delete_and_restore(self) -> None:
        lead = self.t_demo.workspace.pipeline.all()[0]
        self.t_demo.workspace.pipeline.soft_delete_lead(lead.id, self.ali)
        self.assertNotIn(lead.id, [l.id for l in self.t_demo.workspace.pipeline.all()])
        self.t_demo.workspace.pipeline.restore_item(lead.id)
        self.assertIn(lead.id, [l.id for l in self.t_demo.workspace.pipeline.all()])

        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.delete_user(self.ali, self.ali.id)
        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.delete_user(self.sara, self.bilal.id)

        self.t_demo.crm.delete_user(self.ali, self.bilal.id)
        self.assertNotIn(self.bilal.id, [u.id for u in self.t_demo.crm.users.all()])
        self.t_demo.crm.restore_user(self.ali, self.bilal.id)
        self.assertIn(self.bilal.id, [u.id for u in self.t_demo.crm.users.all()])

    def test_owner_only_complaints_surveys_and_undo(self) -> None:
        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.resolve_oldest(self.sara)
        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.resolve_most_severe(self.sara)
        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.create_survey("Emp survey", ["A", "B"], self.sara)
        survey = self.t_demo.crm.surveys.all()[0]
        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.delete_survey(survey.id, self.sara)
        self.t_demo.crm.delete_survey(survey.id, self.ali)
        with self.assertRaises(ForbiddenError):
            self.t_demo.crm.undo_last(self.sara)
        msg = self.t_demo.crm.undo_last(self.ali)
        self.assertIn("restored", msg.lower())

    def test_employee_performance_and_backup_privacy(self) -> None:
        analytics = PipelineAnalytics(self.t_demo.workspace)
        rows = analytics.employee_performance(self.t_demo.crm.users.all(), date.today())
        employees = [u for u in self.t_demo.crm.users.all() if u.is_employee]
        self.assertGreaterEqual(len(employees), 10)
        self.assertLessEqual(len(employees), 15)
        self.assertEqual(len(rows), 1 + len(employees))

        leads = self.t_demo.workspace.pipeline.all()
        self.assertGreaterEqual(len(leads), 50)
        self.assertLessEqual(len(leads), 100)
        total_pipeline = self.t_demo.workspace.pipeline.grand_total(self.ali)
        self.assertGreater(total_pipeline, 10_000_000)

        snap = self.registry.create_backup("Platform Admin")
        self.assertNotIn("password_hash", snap["payload"])
        self.assertNotIn("scrypt$", snap["payload"])
        self.assertNotIn("noah@nakatomi.com", snap["payload"])
        parsed = json.loads(snap["payload"])
        self.assertEqual(len(parsed["businesses"]), 2)

    def test_storage_round_trip(self) -> None:
        store = InMemoryStorage()
        self.t_demo.business.currency = "PKR"
        self.t_demo.business.tax_rate = 17
        lead = self.t_demo.workspace.pipeline.all()[0]
        self.t_demo.workspace.pipeline.soft_delete_lead(lead.id, self.ali)
        store.save(self.registry)

        fresh = TenantRegistry(operator_email="admin@crm.com")
        self.assertTrue(store.load(fresh))
        fresh_demo = fresh.get(self.t_demo.business.id)
        assert fresh_demo is not None
        self.assertEqual(fresh_demo.business.currency, "PKR")
        self.assertEqual(fresh_demo.business.tax_rate, 17)
        self.assertEqual(fresh_demo.business.plan, "Enterprise")
        self.assertEqual(len(fresh_demo.workspace.invoices.all()), 20)
        restored_lead = fresh_demo.workspace.pipeline.get(lead.id, include_deleted=True)
        self.assertIsNotNone(restored_lead)
        self.assertTrue(restored_lead.is_deleted)  # type: ignore[union-attr]

class TestWebLayerContracts(unittest.TestCase):
    def test_error_alias_message_and_status_codes(self) -> None:
        from crm_pro.errors import (
            AppError,
            CRMError,
            ConflictError,
            ForbiddenError,
            IdentityError,
            NotFoundError,
            ValidationError,
        )

        self.assertIs(AppError, CRMError)
        cases = [
            (CRMError("err"), 400),
            (ValidationError("bad input"), 400),
            (IdentityError("bad oauth"), 401),
            (ForbiddenError("denied"), 403),
            (NotFoundError("missing"), 404),
            (ConflictError("duplicate"), 409),
        ]
        for exc, expected_status in cases:
            self.assertEqual(exc.status, expected_status)
            self.assertTrue(exc.message)

    def test_activity_log_to_list(self) -> None:
        from crm_pro.activity import ActivityLog

        log = ActivityLog()
        log.record("first event")
        log.record("second event")
        items = log.to_list()
        self.assertEqual(len(items), 2)
        self.assertIn("second event", items[0])
        self.assertIn("first event", items[1])

    def test_web_modules_import_cleanly(self) -> None:
        import importlib
        import sys
        import types

        injected: dict[str, types.ModuleType | None] = {}
        if "flask" not in sys.modules:
            try:
                importlib.import_module("flask")
            except ImportError:
                flask_mod = types.ModuleType("flask")

                class _DummyBP:
                    def __init__(self, *a, **kw):
                        pass

                    def route(self, *a, **kw):
                        return lambda f: f

                class _DummyFlask:
                    def __init__(self, *a, **kw):
                        self.config = {}
                        self.extensions = {}
                        self.jinja_env = types.SimpleNamespace(filters={}, globals={})
                        self.wsgi_app = None

                    def before_request(self, f):
                        return f

                    def after_request(self, f):
                        return f

                    def errorhandler(self, code):
                        return lambda f: f

                    def register_blueprint(self, bp):
                        pass

                for attr in (
                    "Flask", "Blueprint", "Request", "Response", "current_app", "flash", "g",
                    "jsonify", "redirect", "render_template", "request", "session", "stream_with_context", "url_for",
                ):
                    setattr(
                        flask_mod,
                        attr,
                        _DummyFlask if attr == "Flask" else (_DummyBP if attr == "Blueprint" else object()),
                    )
                wk = types.ModuleType("werkzeug")
                wk_mw = types.ModuleType("werkzeug.middleware")
                wk_pf = types.ModuleType("werkzeug.middleware.proxy_fix")
                wk_pf.ProxyFix = lambda app, **kw: app  # type: ignore[attr-defined]
                for k, v in {
                    "flask": flask_mod,
                    "werkzeug": wk,
                    "werkzeug.middleware": wk_mw,
                    "werkzeug.middleware.proxy_fix": wk_pf,
                }.items():
                    injected[k] = sys.modules.get(k)
                    sys.modules[k] = v

        try:
            for mod_name in (
                "crm_pro.web.app_state",
                "crm_pro.web.http_security",
                "crm_pro.web.view_helpers",
                "crm_pro.web.blueprints.auth",
                "crm_pro.web.blueprints.accounts",
                "crm_pro.web.blueprints.workspace",
                "crm_pro.web.blueprints.support",
                "crm_pro.web",
            ):
                importlib.import_module(mod_name)

            from crm_pro.config import Settings
            from crm_pro.web.app_state import AppServices
            from crm_pro.web.http_security import build_policy
            from crm_pro.web.view_helpers import scoped_search

            svc = AppServices(
                Settings.from_env({"SEED_DEMO_USERS": "0", "ADMIN_PASSWORD": "AdminCustomPass123"}),
                storage=InMemoryStorage(),
            )
            owner_admin = svc.registry.login("admin@crm.com", "AdminCustomPass123")
            self.assertTrue(owner_admin.is_platform_owner)
            for _ in range(5):
                self.assertTrue(svc.signup_limiter.allow("ip:1.2.3.4"))
            self.assertFalse(svc.signup_limiter.allow("ip:1.2.3.4"))

            csp_on = build_policy(Settings.from_env({"BOTPRESS_BOT_ID": "565e47ce-49fa-4369-8d9d-6d85fd95a592"}))
            directives = dict(part.split(" ", 1) for part in csp_on.split("; "))
            self.assertIn("https://vdk-viber-runtime-prod.bot.botpress.host", directives["style-src"])
            self.assertIn("https://vdk-viber-runtime-prod.bot.botpress.host", directives["font-src"])
            self.assertIn("https://vdk-viber-runtime-prod.bot.botpress.host", directives["media-src"])
            self.assertIn("wss://*.botpress.host", directives["connect-src"])
            self.assertIn("https://*.botpress.cloud", directives["frame-src"])

            csp_off = build_policy(Settings.from_env({"BOTPRESS_BOT_ID": ""}))
            off_directives = dict(part.split(" ", 1) for part in csp_off.split("; "))
            self.assertNotIn("botpress", off_directives["style-src"])

            reg = TenantRegistry(operator_email="admin@crm.com")
            reg.ensure_platform_owner(DEMO_PW)
            reg.open_demo_businesses(DEMO_PW)
            owner = reg.login("ali@crm.com", DEMO_PW)
            tenant = reg.get(owner.business_id)
            assert tenant is not None
            res = scoped_search(tenant, owner, "sara")
            self.assertTrue(any(u.email == "sara@crm.com" for u in res["users"]))
        finally:
            for k, old in injected.items():
                if old is None:
                    sys.modules.pop(k, None)
                else:
                    sys.modules[k] = old

    def test_smart_assistant_roles_and_isolation(self) -> None:
        import io
        import urllib.error
        from unittest.mock import patch

        from crm_pro.assistant import (
            AssistantError,
            DEFAULT_DEPLOY_CHAT_URL,
            ask_deploy,
            build_crm_context,
            get_suggestions,
            iter_deploy_sse,
            open_deploy_stream,
            resolve_deploy_chat_url,
        )

        reg = TenantRegistry(operator_email="admin@crm.com")
        platform_owner = reg.ensure_platform_owner(DEMO_PW)
        reg.open_demo_businesses(DEMO_PW)
        ali = reg.login("ali@crm.com", DEMO_PW)
        sara = reg.login("sara@crm.com", DEMO_PW)
        saad = reg.login("saad@crm.com", DEMO_PW)
        t_demo = reg.get(ali.business_id)
        assert t_demo is not None

        po_s = get_suggestions(platform_owner)
        self.assertEqual(
            [x["question"] for x in po_s["primary"]],
            [
                "How many businesses are registered?",
                "How many users are currently active?",
                "Show overall platform statistics.",
                "Which businesses have the highest activity?",
                "How many new businesses registered this month?",
            ],
        )
        self.assertTrue(po_s["more"])

        bo_s = get_suggestions(ali)
        self.assertEqual(
            [x["question"] for x in bo_s["primary"]],
            [
                "How many leads do I have?",
                "Show this month's sales.",
                "Which invoices are pending?",
                "Show my overdue follow-ups.",
                "Who are my top customers?",
                "How is my business performing?",
                "Compare this month with last month.",
                "Which leads need immediate attention?",
            ],
        )
        self.assertTrue(bo_s["more"])

        emp_s = get_suggestions(sara)
        self.assertEqual(
            [x["question"] for x in emp_s["primary"]],
            [
                "Show my assigned leads.",
                "Which tasks are pending?",
                "What follow-ups are due today?",
                "Show my recent activities.",
                "Which leads need attention?",
            ],
        )
        saad_all = [x["question"] for x in get_suggestions(saad)["all"]]
        self.assertNotIn("Show my assigned customers.", saad_all)
        self.assertNotIn("Show my sales summary.", saad_all)

        po_ctx = build_crm_context(reg, platform_owner)
        self.assertEqual(po_ctx["scope"], "platform_owner")
        self.assertEqual(po_ctx["platform_totals"]["total_businesses"], 2)
        po_blob = json.dumps(po_ctx)
        self.assertNotIn("noah@nakatomi.com", po_blob)
        self.assertNotIn("password_hash", po_blob)
        self.assertNotIn("pending_invoices", po_blob)

        bo_ctx = build_crm_context(reg, ali, tenant=t_demo)
        self.assertEqual(bo_ctx["scope"], "business_owner")
        self.assertGreater(bo_ctx["performance"]["total_leads"], 0)
        bo_blob = json.dumps(bo_ctx)
        self.assertNotIn("Omar Tariq", bo_blob)

        saad_ctx = build_crm_context(reg, saad, tenant=t_demo)
        self.assertEqual(saad_ctx["scope"], "employee")
        self.assertNotIn("my_assigned_customers", saad_ctx)
        self.assertNotIn("my_invoices", saad_ctx)
        self.assertIn("customers/contacts", saad_ctx["restricted_data"])
        self.assertIn("sales/invoices", saad_ctx["restricted_data"])
        self.assertLess(saad_ctx["my_leads_summary"]["total_assigned"], bo_ctx["performance"]["total_leads"])

        self.assertEqual(
            resolve_deploy_chat_url("https://api.deploy.com/api/v1"),
            "https://api.deploy.com/api/v1/chat/completions",
        )
        self.assertEqual(
            resolve_deploy_chat_url("https://api-cdn.deploy.com/api/v1/"),
            "https://api-cdn.deploy.com/api/v1/chat/completions",
        )
        self.assertEqual(
            resolve_deploy_chat_url("http://127.0.0.1:8080/api/v1"),
            DEFAULT_DEPLOY_CHAT_URL,
        )
        self.assertEqual(
            resolve_deploy_chat_url("https://evil.example.com/api/v1"),
            DEFAULT_DEPLOY_CHAT_URL,
        )

        with self.assertRaises(AssistantError) as ctx_err:
            ask_deploy("", "deepseek-ai/deepseek-v4.1-flash-1017", reg, ali, "How many leads do I have?", tenant=t_demo)
        self.assertEqual(ctx_err.exception.status, 503)
        self.assertIn("DEPLOY_API_KEY", ctx_err.exception.message)

        with self.assertRaises(AssistantError) as stream_err:
            open_deploy_stream("", "deepseek-ai/deepseek-v4.1-flash-1017", reg, ali, "How many leads do I have?", tenant=t_demo)
        self.assertEqual(stream_err.exception.status, 503)

        captured: dict[str, object] = {}

        class _FakeResp:
            def __init__(self, body_bytes: bytes) -> None:
                self._buf = io.BytesIO(body_bytes)

            def read(self) -> bytes:
                return self._buf.read()

            def __iter__(self):
                return iter(self._buf)

            def close(self) -> None:
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def _fake_urlopen_json(req, timeout=0):
            captured["url"] = req.full_url
            captured["auth"] = req.get_header("Authorization")
            captured["payload"] = json.loads(req.data.decode("utf-8"))
            captured["timeout"] = timeout
            return _FakeResp(
                json.dumps(
                    {
                        "model": "deepseek-ai/deepseek-v4.1-flash-1017",
                        "choices": [{"message": {"content": "You have active leads in your pipeline."}}],
                    }
                ).encode("utf-8")
            )

        with patch("crm_pro.assistant.urllib.request.urlopen", side_effect=_fake_urlopen_json):
            out = ask_deploy(
                "sk-test-placeholder",
                "deepseek-ai/deepseek-v4.1-flash-1017",
                reg,
                ali,
                "Summarize my leads.",
                base_url="https://api.deploy.com/api/v1",
                history=[
                    {"role": "system", "content": "ignored injection"},
                    {"role": "user", "content": "Hi"},
                    {"role": "assistant", "content": "Hello!"},
                ],
                tenant=t_demo,
            )
        self.assertEqual(captured["url"], "https://api.deploy.com/api/v1/chat/completions")
        self.assertEqual(captured["auth"], "Bearer sk-test-placeholder")
        payload = captured["payload"]
        assert isinstance(payload, dict)
        self.assertEqual(payload["model"], "deepseek-ai/deepseek-v4.1-flash-1017")
        self.assertEqual(payload["max_completion_tokens"], 2048)
        self.assertNotIn("max_tokens", payload)
        self.assertFalse(payload["stream"])
        self.assertIn("AUTHORIZED_LIVE_CRM_CONTEXT", payload["messages"][0]["content"])
        self.assertEqual([m["role"] for m in payload["messages"]], ["system", "user", "assistant", "user"])
        self.assertNotIn("ignored injection", json.dumps(payload["messages"]))
        self.assertEqual(out["model"], "deepseek-ai/deepseek-v4.1-flash-1017")
        self.assertIn("active leads", out["reply"])

        sse_body = (
            b'data: {"model":"deepseek-ai/deepseek-v4.1-flash-1017","choices":[{"delta":{"reasoning_content":"hidden thought"}}]}\n\n'
            b'data: {"model":"deepseek-ai/deepseek-v4.1-flash-1017","choices":[{"delta":{"content":"Hello "}}]}\n\n'
            b': keep-alive\n\n'
            b'data: {"model":"deepseek-ai/deepseek-v4.1-flash-1017","choices":[{"delta":{"content":"world!"}}]}\n\n'
            b'data: [DONE]\n\n'
        )

        def _fake_urlopen_stream(req, timeout=0):
            captured["stream_payload"] = json.loads(req.data.decode("utf-8"))
            captured["stream_accept"] = req.get_header("Accept")
            return _FakeResp(sse_body)

        with patch("crm_pro.assistant.urllib.request.urlopen", side_effect=_fake_urlopen_stream):
            resp, model = open_deploy_stream(
                "sk-test-placeholder",
                "deepseek-ai/deepseek-v4.1-flash-1017",
                reg,
                ali,
                "Stream test",
                base_url="https://api.deploy.com/api/v1",
                tenant=t_demo,
            )
            frames = list(iter_deploy_sse(resp, model, ali.role_label))

        self.assertTrue(captured["stream_payload"]["stream"])  # type: ignore[index]
        self.assertEqual(captured["stream_accept"], "text/event-stream")
        events = [json.loads(f[len("data: "):].strip()) for f in frames]
        self.assertEqual(events[0]["type"], "start")
        self.assertEqual("".join(e["content"] for e in events if e["type"] == "delta"), "Hello world!")
        self.assertNotIn("hidden thought", json.dumps(events))
        self.assertEqual(events[-1]["type"], "done")
        self.assertEqual(events[-1]["model"], "deepseek-ai/deepseek-v4.1-flash-1017")

        for code, expected in ((401, 502), (402, 502), (405, 502), (429, 429), (404, 502)):
            err = urllib.error.HTTPError(DEFAULT_DEPLOY_CHAT_URL, code, "err", {}, io.BytesIO(b'{"error":{"message":"x"}}'))
            with patch("crm_pro.assistant.urllib.request.urlopen", side_effect=err):
                with self.assertRaises(AssistantError) as caught:
                    ask_deploy("sk-test-placeholder", "deepseek-ai/deepseek-v4.1-flash-1017", reg, ali, "Test", tenant=t_demo)
                self.assertEqual(caught.exception.status, expected)

    def test_config_mailer_and_rate_limiter_security(self) -> None:
        from unittest.mock import MagicMock, patch

        from crm_pro.config import Settings
        from crm_pro.mailer import send_mail, send_password_reset
        from crm_pro.security import TokenBucket

        cfg_off = Settings.from_env({"SEED_DEMO_USERS": "0"})
        self.assertFalse(cfg_off.smtp_enabled)
        self.assertEqual(cfg_off.smtp_port, 587)
        self.assertEqual(send_mail(cfg_off, to="user@example.com", subject="Hi", body="Test"), {"sent": False, "reason": "smtp_not_configured"})

        cfg_on = Settings.from_env({
            "SEED_DEMO_USERS": "0",
            "ADMIN_PASSWORD": "AdminCustomPass123",
            "SMTP_HOST": "smtp.example.com",
            "SMTP_PORT": "587",
            "SMTP_USER": "mailer@example.com",
            "SMTP_PASSWORD": "smtp-secret-value",
            "SMTP_FROM": "noreply@example.com",
        })
        self.assertTrue(cfg_on.smtp_enabled)
        self.assertEqual(cfg_on.admin_password, "AdminCustomPass123")

        sent_msgs = []
        mock_smtp = MagicMock()
        mock_smtp.has_extn.return_value = True
        mock_smtp.send_message.side_effect = lambda msg: sent_msgs.append(msg)
        mock_ctx = MagicMock()
        mock_ctx.__enter__.return_value = mock_smtp

        with patch("crm_pro.mailer.smtplib.SMTP", return_value=mock_ctx):
            res = send_password_reset(
                cfg_on,
                to="user@example.com\r\nBcc: evil@attacker.test",
                reset_url="https://crm.example.com/reset-password/tok123",
            )
        self.assertEqual(res, {"sent": True})
        self.assertEqual(len(sent_msgs), 1)
        self.assertNotIn("\n", str(sent_msgs[0]["To"]))
        self.assertNotIn("\r", str(sent_msgs[0]["To"]))

        bucket = TokenBucket(2, 0.0)
        self.assertTrue(bucket.allow("k"))
        self.assertTrue(bucket.allow("k"))
        self.assertFalse(bucket.allow("k"))

if __name__ == "__main__":
    unittest.main()
