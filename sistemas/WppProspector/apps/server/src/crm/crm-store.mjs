import { randomUUID } from "node:crypto";
export const CRM_STAGES = [
    "new",
    "contacted",
    "replied",
    "qualified",
    "meeting",
    "proposal",
    "negotiation",
    "won",
    "lost"
];
const str = (r, k)=>String(r[k] ?? "");
const euro = (n)=>Number(n ?? 0) / 100;
export class CrmStore {
    db;
    clock;
    constructor(db, clock = ()=>new Date()){
        this.db = db;
        this.clock = clock;
    }
    now() {
        return this.clock().toISOString();
    }
    conversationExists(phone) {
        return Boolean(this.db.prepare("SELECT 1 FROM conversation_index WHERE lead_phone=?").get(phone));
    }
    getConversationContext(phone) {
        const lead = this.db.prepare(`SELECT phone,display_name AS displayName,source,notes,company,segment,city,company_id AS companyId
      FROM leads WHERE phone=?`).get(phone);
        const joined = `SELECT o.*,c.name AS company_name,l.display_name AS lead_name,
      cp.name AS campaign_name,u.username AS owner_username
      FROM crm_opportunities o JOIN crm_companies c ON c.id=o.company_id
      JOIN leads l ON l.phone=o.lead_phone
      LEFT JOIN crm_campaigns cp ON cp.id=o.campaign_id
      LEFT JOIN crm_team_users u ON u.id=o.owner_user_id`;
        const opportunities = this.db.prepare(joined + ` WHERE o.lead_phone=? OR EXISTS (
      SELECT 1 FROM crm_opportunity_conversations rel
      WHERE rel.opportunity_id=o.id AND rel.lead_phone=?
    ) ORDER BY o.updated_at DESC LIMIT 500`).all(phone, phone).map((row)=>this.opportunityRow(row));
        const matchingCompany = lead?.companyId ? String(lead.companyId) : "";
        const suggestions = matchingCompany ? this.db.prepare(joined + ` WHERE o.company_id=? AND o.lead_phone<>?
      AND NOT EXISTS (SELECT 1 FROM crm_opportunity_conversations rel WHERE rel.opportunity_id=o.id AND rel.lead_phone=?)
      ORDER BY o.updated_at DESC LIMIT 10`).all(matchingCompany, phone, phone).map((row)=>this.opportunityRow(row)) : [];
        return {
            phone,
            exists: this.conversationExists(phone),
            lead: lead ?? null,
            opportunities,
            suggestions
        };
    }
    saveConversationContact(phone, input) {
        if (!this.conversationExists(phone)) throw new Error("Conversa não encontrada.");
        const fields = Object.entries({
            display_name: input.displayName,
            company: input.company,
            segment: input.segment,
            city: input.city,
            notes: input.notes
        }).filter((entry)=>typeof entry[1] === "string");
        if (!this.exists("leads", "phone", phone)) {
            const at = this.now();
            this.db.prepare("INSERT INTO leads(phone,source,prospecting_state,created_at,updated_at) VALUES(?,'whatsapp_inbound','pending',?,?)").run(phone, at, at);
        }
        if (fields.length > 0) {
            const sql = "UPDATE leads SET " + fields.map(([key])=>key + "=?").join(",") + ",updated_at=? WHERE phone=?";
            this.db.prepare(sql).run(...fields.map(([, value])=>value.trim()), this.now(), phone);
        }
        return this.getConversationContext(phone).lead;
    }
    linkConversation(phone, opportunityId) {
        if (!this.conversationExists(phone)) throw new Error("Conversa não encontrada.");
        if (!this.exists("leads", "phone", phone)) throw new Error("Cadastre o contato antes de vincular.");
        const opportunity = this.getOpportunity(opportunityId);
        if (!opportunity) throw new Error("Oportunidade não encontrada.");
        if (opportunity.leadPhone === phone) return true;
        this.db.prepare(`INSERT OR IGNORE INTO crm_opportunity_conversations(opportunity_id,lead_phone,source,linked_at)
      VALUES(?,?,'manual',?)`).run(opportunityId, phone, this.now());
        return true;
    }
    unlinkConversation(phone, opportunityId) {
        if (this.getOpportunity(opportunityId)?.leadPhone === phone) throw new Error("O contato principal da oportunidade não pode ser desvinculado; edite a oportunidade.");
        return Number(this.db.prepare("DELETE FROM crm_opportunity_conversations WHERE opportunity_id=? AND lead_phone=?").run(opportunityId, phone).changes) > 0;
    }
    listOpportunityConversations(opportunityId) {
        const opportunity = this.getOpportunity(opportunityId);
        if (!opportunity) throw new Error("Oportunidade não encontrada.");
        const additional = this.db.prepare("SELECT lead_phone AS phone FROM crm_opportunity_conversations WHERE opportunity_id=? ORDER BY linked_at,lead_phone").all(opportunityId).map((r)=>r.phone);
        return [
            ...new Set([
                opportunity.leadPhone,
                ...additional
            ])
        ];
    }
    exists(table, column, id) {
        return Boolean(this.db.prepare("SELECT 1 FROM " + table + " WHERE " + column + " = ?").get(id));
    }
    listCompanies() {
        const rows = this.db.prepare(`
      SELECT c.*,
      (SELECT count(*) FROM leads l WHERE l.company_id=c.id) AS lead_count,
      (SELECT count(*) FROM crm_opportunities o WHERE o.company_id=c.id) AS opportunity_count,
      (SELECT coalesce(sum(coalesce(q.total_cents,o.estimated_cents)),0)
         FROM crm_opportunities o LEFT JOIN crm_quotes q ON q.opportunity_id=o.id
         WHERE o.company_id=c.id AND o.stage NOT IN ('lost','won')) AS pipeline_cents
      FROM crm_companies c ORDER BY c.name COLLATE NOCASE, c.id LIMIT 500`).all();
        return rows.map((r)=>({
                id: str(r, "id"),
                name: str(r, "name"),
                city: str(r, "city"),
                segment: str(r, "segment"),
                leadCount: Number(r.lead_count),
                opportunityCount: Number(r.opportunity_count),
                pipelineValue: euro(r.pipeline_cents)
            }));
    }
    createCompany(data) {
        const id = randomUUID(), at = this.now();
        this.db.prepare("INSERT INTO crm_companies(id,name,city,segment,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(id, data.name.trim(), data.city?.trim() ?? "", data.segment?.trim() ?? "", at, at);
        return this.listCompanies().find((c)=>c.id === id);
    }
    updateCompany(id, patch) {
        const old = this.db.prepare("SELECT * FROM crm_companies WHERE id=?").get(id);
        if (!old) return null;
        this.db.prepare("UPDATE crm_companies SET name=?,city=?,segment=?,updated_at=? WHERE id=?").run(patch.name ?? str(old, "name"), patch.city ?? str(old, "city"), patch.segment ?? str(old, "segment"), this.now(), id);
        return this.listCompanies().find((c)=>c.id === id) ?? null;
    }
    listOpportunities() {
        const rows = this.db.prepare(`
      SELECT o.*,c.name AS company_name,l.display_name AS lead_name,
      cp.name AS campaign_name,u.username AS owner_username
      FROM crm_opportunities o JOIN crm_companies c ON c.id=o.company_id
      JOIN leads l ON l.phone=o.lead_phone
      LEFT JOIN crm_campaigns cp ON cp.id=o.campaign_id
      LEFT JOIN crm_team_users u ON u.id=o.owner_user_id
      ORDER BY o.updated_at DESC,o.id LIMIT 500`).all();
        return rows.map((r)=>this.opportunityRow(r));
    }
    getOpportunity(id) {
        const row = this.db.prepare(`
      SELECT o.*,c.name AS company_name,l.display_name AS lead_name,cp.name AS campaign_name,u.username AS owner_username
      FROM crm_opportunities o JOIN crm_companies c ON c.id=o.company_id JOIN leads l ON l.phone=o.lead_phone
      LEFT JOIN crm_campaigns cp ON cp.id=o.campaign_id
      LEFT JOIN crm_team_users u ON u.id=o.owner_user_id WHERE o.id=?`).get(id);
        return row ? this.opportunityRow(row) : null;
    }
    opportunityRow(r) {
        return {
            id: str(r, "id"),
            title: str(r, "title"),
            companyId: str(r, "company_id"),
            companyName: str(r, "company_name"),
            leadName: str(r, "lead_name") || str(r, "lead_phone"),
            leadPhone: str(r, "lead_phone"),
            stage: r.stage,
            estimatedValue: euro(r.estimated_cents),
            owner: str(r, "owner_username") || str(r, "owner"),
            ...r.owner_user_id ? {
                ownerUserId: str(r, "owner_user_id")
            } : {},
            nextAction: str(r, "next_action"),
            nextActionAt: str(r, "next_action_at"),
            ...r.campaign_id ? {
                campaignId: str(r, "campaign_id"),
                campaignName: str(r, "campaign_name")
            } : {},
            qualification: str(r, "qualification"),
            source: str(r, "source"),
            createdAt: str(r, "created_at"),
            probabilityPercent: Number(r.probability_percent ?? 0),
            lossReason: str(r, "loss_reason")
        };
    }
    createOpportunity(input) {
        if (!this.exists("crm_companies", "id", input.companyId)) throw new Error("Empresa não encontrada.");
        if (!this.exists("leads", "phone", input.leadPhone)) throw new Error("Lead não encontrado; cadastre ou importe primeiro.");
        if (input.campaignId && !this.exists("crm_campaigns", "id", input.campaignId)) throw new Error("Campanha não encontrada.");
        if (input.campaignId && !this.hasCampaignMember(input.campaignId, input.leadPhone)) throw new Error("Lead não pertence à campanha.");
        const id = randomUUID(), at = this.now(), stage = input.stage ?? "new";
        this.db.exec("BEGIN");
        try {
            this.db.prepare(`INSERT INTO crm_opportunities
      (id,title,company_id,lead_phone,stage,estimated_cents,owner,next_action,next_action_at,campaign_id,source,qualification,created_at,updated_at,won_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.title.trim(), input.companyId, input.leadPhone, stage, Math.round((input.estimatedValue ?? 0) * 100), input.owner ?? "", input.nextAction ?? "", input.nextActionAt ?? "", input.campaignId ?? null, input.source ?? "", input.qualification ?? "", at, at, stage === "won" ? at : null);
            this.db.prepare("UPDATE crm_opportunities SET probability_percent=?,loss_reason=?,owner_user_id=? WHERE id=?").run(input.probabilityPercent ?? 0, input.lossReason ?? "", input.ownerUserId ?? null, id);
            this.db.prepare("UPDATE leads SET company_id=?,updated_at=? WHERE phone=? AND company_id IS NULL").run(input.companyId, at, input.leadPhone);
            this.db.prepare("INSERT INTO crm_stage_events(id,opportunity_id,from_stage,to_stage,occurred_at) VALUES(?,?,?,?,?)").run(randomUUID(), id, null, stage, at);
            this.db.exec("COMMIT");
        } catch (e) {
            this.db.exec("ROLLBACK");
            throw e;
        }
        return this.getOpportunity(id);
    }
    updateOpportunity(id, patch) {
        const old = this.db.prepare("SELECT * FROM crm_opportunities WHERE id=?").get(id);
        if (!old) return null;
        const companyId = patch.companyId ?? str(old, "company_id");
        const leadPhone = patch.leadPhone ?? str(old, "lead_phone");
        const campaignId = patch.campaignId === undefined ? old.campaign_id == null ? null : String(old.campaign_id) : patch.campaignId;
        if (!this.exists("crm_companies", "id", companyId)) throw new Error("Empresa não encontrada.");
        if (!this.exists("leads", "phone", leadPhone)) throw new Error("Lead não encontrado.");
        if (campaignId && !this.exists("crm_campaigns", "id", String(campaignId))) throw new Error("Campanha não encontrada.");
        if (campaignId && !this.hasCampaignMember(String(campaignId), leadPhone)) throw new Error("Lead não pertence à campanha.");
        const stage = patch.stage ?? old.stage, at = this.now();
        const wonAt = stage === "won" ? old.stage === "won" && old.won_at ? String(old.won_at) : at : null;
        this.db.exec("BEGIN");
        try {
            this.db.prepare(`UPDATE crm_opportunities SET title=?,company_id=?,lead_phone=?,stage=?,estimated_cents=?,
      owner=?,next_action=?,next_action_at=?,campaign_id=?,source=?,qualification=?,updated_at=?,won_at=? WHERE id=?`).run(patch.title ?? str(old, "title"), companyId, leadPhone, stage, patch.estimatedValue === undefined ? Number(old.estimated_cents) : Math.round(patch.estimatedValue * 100), patch.owner ?? (patch.ownerUserId === null ? "" : str(old, "owner")), patch.nextAction ?? str(old, "next_action"), patch.nextActionAt ?? str(old, "next_action_at"), campaignId ?? null, patch.source ?? str(old, "source"), patch.qualification ?? str(old, "qualification"), at, wonAt ?? null, id);
            this.db.prepare("UPDATE crm_opportunities SET probability_percent=?,loss_reason=?,owner_user_id=? WHERE id=?").run(patch.probabilityPercent ?? Number(old.probability_percent ?? 0), patch.lossReason ?? str(old, "loss_reason"), patch.ownerUserId === undefined ? old.owner_user_id == null ? null : String(old.owner_user_id) : patch.ownerUserId, id);
            if (stage !== old.stage) this.db.prepare("INSERT INTO crm_stage_events(id,opportunity_id,from_stage,to_stage,occurred_at) VALUES(?,?,?,?,?)").run(randomUUID(), id, old.stage, stage, at);
            this.db.exec("COMMIT");
        } catch (e) {
            this.db.exec("ROLLBACK");
            throw e;
        }
        return this.getOpportunity(id);
    }
    getOpportunityHistory(id) {
        const rows = this.db.prepare("SELECT from_stage,to_stage,occurred_at FROM crm_stage_events WHERE opportunity_id=? ORDER BY occurred_at,rowid").all(id);
        return rows.map((r)=>({
                fromStage: r.from_stage == null ? null : String(r.from_stage),
                toStage: str(r, "to_stage"),
                occurredAt: str(r, "occurred_at")
            }));
    }
    hasCampaignMember(campaignId, phone) {
        return Boolean(this.db.prepare("SELECT 1 FROM crm_campaign_members WHERE campaign_id=? AND lead_phone=?").get(campaignId, phone));
    }
    listAvailableFollowups(phone) {
        return this.db.prepare(`SELECT id,phone,due_at AS dueAt,state,message
      FROM automation_followups WHERE phone=? AND state IN ('pending','sending','sent')
      ORDER BY due_at DESC LIMIT 100`).all(phone);
    }
    listAssignableOperators() {
        return this.db.prepare("SELECT id,username,role FROM crm_team_users WHERE active=1 ORDER BY username LIMIT 500").all();
    }
    recordCampaignSend(campaignId, phone, wamid) {
        if (!wamid.trim()) throw new Error("Identificador de envio ausente.");
        if (!this.db.prepare("SELECT 1 FROM crm_campaign_members WHERE campaign_id=? AND lead_phone=?").get(campaignId, phone)) throw new Error("Lead não pertence à campanha.");
        return Number(this.db.prepare(`INSERT INTO crm_campaign_deliveries(id,campaign_id,lead_phone,wamid,status,sent_at)
      VALUES(?,?,?,?,'sent',?) ON CONFLICT(wamid) DO NOTHING`).run(randomUUID(), campaignId, phone, wamid, this.now()).changes) === 1;
    }
    recordCampaignFailure(campaignId, phone) {
        if (!this.db.prepare("SELECT 1 FROM crm_campaign_members WHERE campaign_id=? AND lead_phone=?").get(campaignId, phone)) throw new Error("Lead não pertence à campanha.");
        this.db.prepare(`INSERT INTO crm_campaign_deliveries(id,campaign_id,lead_phone,status,failed_at)
      VALUES(?,?,?,'failed',?)`).run(randomUUID(), campaignId, phone, this.now());
    }
    recordCampaignReply(phone, messageId, receivedAt = this.clock()) {
        const timestamp = receivedAt.toISOString();
        if (messageId && this.db.prepare("SELECT 1 FROM crm_campaign_deliveries WHERE reply_message_id=?").get(messageId)) return false;
        const last = this.db.prepare(`SELECT id FROM crm_campaign_deliveries
      WHERE lead_phone=? AND status='sent' AND sent_at<=?
      ORDER BY sent_at DESC,rowid DESC LIMIT 1`).get(phone, timestamp);
        if (!last) return false;
        return Number(this.db.prepare(`UPDATE crm_campaign_deliveries
      SET status='replied',replied_at=?,reply_message_id=? WHERE id=? AND status='sent'`).run(timestamp, messageId ?? null, last.id).changes) === 1;
    }
    createCampaign(data) {
        const id = randomUUID(), at = this.now(), status = data.status ?? "draft";
        this.db.prepare("INSERT INTO crm_campaigns(id,name,status,started_at,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(id, data.name.trim(), status, status === "running" ? at : null, at, at);
        return this.listCampaigns().find((c)=>c.id === id);
    }
    updateCampaign(id, patch) {
        const old = this.db.prepare("SELECT * FROM crm_campaigns WHERE id=?").get(id);
        if (!old) return null;
        const status = patch.status ?? old.status, at = this.now();
        this.db.prepare("UPDATE crm_campaigns SET name=?,status=?,started_at=?,updated_at=? WHERE id=?").run(patch.name ?? str(old, "name"), status, status === "running" ? old.started_at == null ? at : String(old.started_at) : old.started_at == null ? null : String(old.started_at), at, id);
        return this.listCampaigns().find((c)=>c.id === id) ?? null;
    }
    listCampaigns() {
        const rows = this.db.prepare(`
      SELECT c.*,
      (SELECT count(*) FROM crm_campaign_members m WHERE m.campaign_id=c.id) AS audience,
      (SELECT count(DISTINCT d.lead_phone) FROM crm_campaign_deliveries d WHERE d.campaign_id=c.id AND d.status IN ('sent','replied')) AS sent,
      (SELECT count(DISTINCT d.lead_phone) FROM crm_campaign_deliveries d WHERE d.campaign_id=c.id AND d.status='replied') AS replied,
      (SELECT count(DISTINCT d.lead_phone) FROM crm_campaign_deliveries d WHERE d.campaign_id=c.id AND d.status='failed') AS failed,
      (SELECT count(*) FROM crm_opportunities o WHERE o.campaign_id=c.id) AS opportunities,
      (SELECT count(*) FROM crm_opportunities o WHERE o.campaign_id=c.id AND o.stage IN ('qualified','meeting','proposal','negotiation','won')) AS qualified,
      (SELECT count(*) FROM crm_opportunities o WHERE o.campaign_id=c.id AND o.stage='won') AS won
      FROM crm_campaigns c ORDER BY c.created_at DESC,c.id LIMIT 500`).all();
        return rows.map((r)=>({
                id: str(r, "id"),
                name: str(r, "name"),
                status: r.status,
                audience: Number(r.audience),
                sent: Number(r.sent),
                replied: Number(r.replied),
                failed: Number(r.failed),
                opportunities: Number(r.opportunities),
                qualified: Number(r.qualified),
                won: Number(r.won),
                ...r.started_at ? {
                    startedAt: str(r, "started_at")
                } : {}
            }));
    }
    addCampaignMembers(campaignId, phones) {
        if (!this.exists("crm_campaigns", "id", campaignId)) throw new Error("Campanha não encontrada.");
        let added = 0;
        const missing = [];
        this.db.exec("BEGIN");
        try {
            for (const phone of new Set(phones)){
                if (!this.exists("leads", "phone", phone)) {
                    missing.push(phone);
                    continue;
                }
                const result = this.db.prepare("INSERT OR IGNORE INTO crm_campaign_members(campaign_id,lead_phone,added_at) VALUES(?,?,?)").run(campaignId, phone, this.now());
                added += Number(result.changes);
            }
            this.db.exec("COMMIT");
        } catch (e) {
            this.db.exec("ROLLBACK");
            throw e;
        }
        return {
            added,
            missing
        };
    }
    listCampaignMembers(id) {
        return this.db.prepare("SELECT lead_phone FROM crm_campaign_members WHERE campaign_id=? ORDER BY added_at,lead_phone").all(id).map((r)=>str(r, "lead_phone"));
    }
    removeCampaignMember(id, phone) {
        return Number(this.db.prepare("DELETE FROM crm_campaign_members WHERE campaign_id=? AND lead_phone=?").run(id, phone).changes) > 0;
    }
    convertLeadToCustomer(leadPhone) {
        const lead = this.db.prepare("SELECT phone,display_name,company FROM leads WHERE phone=?").get(leadPhone);
        if (!lead) throw new Error("Lead não encontrado.");
        const prev = this.db.prepare("SELECT * FROM crm_customers WHERE lead_phone=?").get(leadPhone);
        if (prev) return this.customerRow(prev);
        const company = this.db.prepare("SELECT company_id FROM leads WHERE phone=?").get(leadPhone);
        const id = randomUUID(), at = this.now();
        this.db.prepare("INSERT OR IGNORE INTO crm_customers(id,lead_phone,name,company_id,created_at,updated_at) VALUES(?,?,?,?,?,?)").run(id, leadPhone, str(lead, "display_name") || leadPhone, company?.company_id == null ? null : String(company.company_id), at, at);
        const saved = this.db.prepare("SELECT * FROM crm_customers WHERE lead_phone=?").get(leadPhone);
        return this.customerRow(saved);
    }
    customerRow(row) {
        const lead = this.db.prepare("SELECT display_name,company_id FROM leads WHERE phone=?").get(str(row, "lead_phone"));
        return {
            id: str(row, "id"),
            leadPhone: str(row, "lead_phone"),
            name: (lead ? str(lead, "display_name") : "") || str(row, "lead_phone"),
            companyId: lead?.company_id == null ? null : String(lead.company_id),
            createdAt: str(row, "created_at")
        };
    }
    linkLeadCompany(leadPhone, companyId) {
        if (!this.exists("leads", "phone", leadPhone)) throw new Error("Lead não encontrado.");
        if (companyId !== null && !this.exists("crm_companies", "id", companyId)) throw new Error("Empresa não encontrada.");
        this.db.prepare("UPDATE leads SET company_id=?,updated_at=? WHERE phone=?").run(companyId, this.now(), leadPhone);
        return this.db.prepare("SELECT phone,company_id FROM leads WHERE phone=?").get(leadPhone);
    }
    listCustomers(limit = 200) {
        const size = Math.max(1, Math.min(500, Math.trunc(limit)));
        return this.db.prepare("SELECT * FROM crm_customers ORDER BY created_at DESC,id LIMIT ?").all(size).map((row)=>this.customerRow(row));
    }
    createQuote(input) {
        const opp = this.getOpportunity(input.opportunityId);
        if (!opp) throw new Error("Oportunidade não encontrada.");
        const prior = this.db.prepare("SELECT id FROM crm_quotes WHERE opportunity_id=?").get(opp.id);
        if (prior) return this.getQuote(str(prior, "id"));
        if (!input.items.length || input.items.length > 100) throw new Error("Orçamento precisa de 1 a 100 itens.");
        const items = input.items.map((item)=>{
            const description = item.description.trim(), quantity = item.quantity, unitCents = Math.round(item.unitPrice * 100);
            if (!description || description.length > 200 || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(item.unitPrice) || item.unitPrice < 0 || !Number.isSafeInteger(unitCents) || !Number.isSafeInteger(Math.round(quantity * unitCents))) throw new Error("Item do orçamento inválido.");
            return {
                description,
                quantity,
                unitCents,
                lineCents: Math.round(quantity * unitCents)
            };
        });
        const totalCents = items.reduce((sum, item)=>sum + item.lineCents, 0);
        if (!Number.isSafeInteger(totalCents)) throw new Error("Valor de orçamento acima do limite.");
        const customer = this.convertLeadToCustomer(opp.leadPhone), id = randomUUID(), at = this.now();
        this.db.exec("BEGIN");
        try {
            this.db.prepare("INSERT INTO crm_quotes(id,opportunity_id,customer_id,notes,total_cents,created_at) VALUES(?,?,?,?,?,?)").run(id, opp.id, customer.id, input.notes?.trim() ?? "", totalCents, at);
            const add = this.db.prepare("INSERT INTO crm_quote_items(id,quote_id,description,quantity,unit_cents,line_cents) VALUES(?,?,?,?,?,?)");
            for (const item of items)add.run(randomUUID(), id, item.description, item.quantity, item.unitCents, item.lineCents);
            if ([
                "new",
                "contacted",
                "replied",
                "qualified",
                "meeting"
            ].includes(opp.stage)) {
                this.db.prepare("UPDATE crm_opportunities SET stage='proposal',updated_at=? WHERE id=?").run(at, opp.id);
                this.db.prepare("INSERT INTO crm_stage_events(id,opportunity_id,from_stage,to_stage,occurred_at) VALUES(?,?,?,?,?)").run(randomUUID(), opp.id, opp.stage, "proposal", at);
            }
            this.db.exec("COMMIT");
        } catch (error) {
            this.db.exec("ROLLBACK");
            throw error;
        }
        return this.getQuote(id);
    }
    getQuote(id) {
        const quote = this.db.prepare("SELECT * FROM crm_quotes WHERE id=?").get(id);
        if (!quote) return null;
        const items = this.db.prepare("SELECT * FROM crm_quote_items WHERE quote_id=? ORDER BY rowid").all(id);
        return {
            id: str(quote, "id"),
            opportunityId: str(quote, "opportunity_id"),
            customerId: str(quote, "customer_id"),
            notes: str(quote, "notes"),
            totalCents: Number(quote.total_cents),
            status: str(quote, "status"),
            createdAt: str(quote, "created_at"),
            items: items.map((item)=>({
                    id: str(item, "id"),
                    description: str(item, "description"),
                    quantity: Number(item.quantity),
                    unitCents: Number(item.unit_cents),
                    lineCents: Number(item.line_cents)
                }))
        };
    }
    listQuotes(limit = 100) {
        const size = Math.max(1, Math.min(500, Math.trunc(limit)));
        return this.db.prepare("SELECT id FROM crm_quotes ORDER BY created_at DESC,id LIMIT ?").all(size).map((row)=>this.getQuote(str(row, "id")));
    }
    createActivity(input) {
        const opp = this.getOpportunity(input.opportunityId);
        if (!opp) throw new Error("Oportunidade não encontrada.");
        if (input.followupId) {
            const followup = this.db.prepare("SELECT phone FROM automation_followups WHERE id=?").get(input.followupId);
            if (!followup || followup.phone !== opp.leadPhone) throw new Error("Follow-up não pertence ao lead da oportunidade.");
            if (input.kind !== "WHATSAPP") throw new Error("Somente atividades WhatsApp podem vincular follow-up.");
        }
        const id = randomUUID(), at = this.now();
        const linked = input.followupId ? this.db.prepare("SELECT state,sent_at FROM automation_followups WHERE id=?").get(input.followupId) : undefined;
        const done = linked?.state === "sent";
        this.db.prepare(`INSERT INTO crm_activities
      (id,opportunity_id,kind,subject,due_at,owner,owner_user_id,followup_id,created_at,status,completed_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.opportunityId, input.kind, input.subject.trim(), input.dueAt, input.owner?.trim() ?? "", input.ownerUserId ?? null, input.followupId ?? null, at, done ? "DONE" : "OPEN", done ? linked?.sent_at == null ? at : String(linked.sent_at) : null);
        return this.getActivity(id);
    }
    getActivity(id) {
        const row = this.db.prepare(`SELECT a.*,u.username AS owner_username,f.state AS followup_state,
      f.due_at AS followup_due_at FROM crm_activities a
      LEFT JOIN crm_team_users u ON u.id=a.owner_user_id
      LEFT JOIN automation_followups f ON f.id=a.followup_id WHERE a.id=?`).get(id);
        if (!row) return null;
        return {
            id: str(row, "id"),
            opportunityId: str(row, "opportunity_id"),
            kind: str(row, "kind"),
            subject: str(row, "subject"),
            dueAt: str(row, "followup_due_at").slice(0, 10) || str(row, "due_at"),
            owner: str(row, "owner_username") || str(row, "owner"),
            ownerUserId: row.owner_user_id == null ? null : str(row, "owner_user_id"),
            followupId: row.followup_id == null ? null : str(row, "followup_id"),
            followupState: row.followup_id == null ? null : str(row, "followup_state"),
            status: str(row, "status"),
            createdAt: str(row, "created_at"),
            completedAt: row.completed_at == null ? null : str(row, "completed_at")
        };
    }
    listActivities(filter = {}) {
        const sql = [
            "SELECT * FROM crm_activities WHERE 1=1"
        ], values = [];
        if (filter.status) {
            sql.push("AND status=?");
            values.push(filter.status);
        }
        if (filter.opportunityId) {
            sql.push("AND opportunity_id=?");
            values.push(filter.opportunityId);
        }
        if (filter.owner) {
            sql.push("AND (owner=? OR owner_user_id IN (SELECT id FROM crm_team_users WHERE username=?))");
            values.push(filter.owner, filter.owner);
        }
        sql.push("ORDER BY due_at,id LIMIT 500");
        return this.db.prepare(sql.join(" ")).all(...values).map((row)=>this.getActivity(str(row, "id")));
    }
    completeActivity(id) {
        this.db.prepare("UPDATE crm_activities SET status='DONE',completed_at=? WHERE id=? AND status='OPEN'").run(this.now(), id);
        return this.getActivity(id);
    }
    commercialReport() {
        const opportunities = this.db.prepare(`SELECT o.stage,o.source,o.probability_percent,
      COALESCE(t.username,o.owner) AS owner,
      COALESCE(q.total_cents,o.estimated_cents) AS effective_cents
      FROM crm_opportunities o
      LEFT JOIN crm_team_users t ON t.id=o.owner_user_id
      LEFT JOIN crm_quotes q ON q.opportunity_id=o.id`).all();
        const group = (key)=>{
            const totals = new Map();
            for (const opp of opportunities){
                const name = str(opp, key) || "Não informado", current = totals.get(name) ?? {
                    name,
                    total: 0,
                    won: 0,
                    valueCents: 0
                };
                current.total++;
                if (opp.stage === "won") current.won++;
                current.valueCents += Number(opp.effective_cents);
                totals.set(name, current);
            }
            return [
                ...totals.values()
            ].map(({ valueCents, ...other })=>({
                    ...other,
                    value: valueCents / 100
                })).sort((a, b)=>b.total - a.total || a.name.localeCompare(b.name));
        };
        const today = this.now().slice(0, 10);
        const overdue = this.db.prepare(`SELECT count(*) AS total FROM crm_activities a
      LEFT JOIN automation_followups f ON f.id=a.followup_id
      WHERE a.status='OPEN' AND substr(COALESCE(f.due_at,a.due_at),1,10) < ?`).get(today);
        return {
            total: opportunities.length,
            won: opportunities.filter((o)=>o.stage === "won").length,
            openValue: opportunities.filter((o)=>o.stage !== "won" && o.stage !== "lost").reduce((sum, o)=>sum + Number(o.effective_cents), 0) / 100,
            weightedValue: opportunities.filter((o)=>o.stage !== "won" && o.stage !== "lost").reduce((sum, o)=>sum + Number(o.effective_cents) * Number(o.probability_percent) / 100, 0) / 100,
            overdueActivities: Number(overdue.total),
            byOwner: group("owner"),
            bySource: group("source")
        };
    }
    conversionMetrics() {
        const rows = this.db.prepare(`SELECT o.stage,COALESCE(q.total_cents,o.estimated_cents) AS quoted_cents
      FROM crm_opportunities o LEFT JOIN crm_quotes q ON q.opportunity_id=o.id`).all();
        const qualified = new Set([
            "qualified",
            "meeting",
            "proposal",
            "negotiation",
            "won"
        ]);
        const proposal = new Set([
            "proposal",
            "negotiation",
            "won"
        ]);
        return {
            total: rows.length,
            qualified: rows.filter((r)=>qualified.has(str(r, "stage"))).length,
            proposal: rows.filter((r)=>proposal.has(str(r, "stage"))).length,
            won: rows.filter((r)=>r.stage === "won").length,
            wonValue: rows.filter((r)=>r.stage === "won").reduce((n, r)=>n + Number(r.quoted_cents), 0) / 100,
            stages: Object.fromEntries(CRM_STAGES.map((stage)=>[
                    stage,
                    rows.filter((r)=>r.stage === stage).length
                ]))
        };
    }
}
