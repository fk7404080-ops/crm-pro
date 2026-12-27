// Fake sample data: 6 businesses, records spread over the last 20 days. Runs when SEED_SAMPLE_DATA=1.
import { Role, STAGES } from "./models.js";
import { PasswordHasher, PasswordPolicy } from "./security.js";

// name, currency, city, leads, users (owner included)
const BUSINESSES = [
  ["Bright Path Traders", "USD", "Karachi", 50, 15],
  ["Sunrise Textiles", "PKR", "Lahore", 34, 14],
  ["Green Valley Foods", "USD", "Faisalabad", 27, 13],
  ["Metro Electronics", "PKR", "Karachi", 18, 12],
  ["Silver Oak Interiors", "USD", "Islamabad", 8, 11],
  ["Blue Harbor Logistics", "PKR", "Multan", 5, 10],
];
const FIRST = ["Ali", "Sara", "Bilal", "Ayesha", "Usman", "Hina", "Sana", "Iqra", "Imran", "Danish", "Noor", "Ahmed", "Kashif", "Zain", "Fatima", "Farhan", "Omar", "Maryam", "Hira", "Hamza", "Rabia", "Zara", "Taha", "Lubna"];
const LAST = ["Raza", "Khan", "Ahmed", "Noor", "Tariq", "Malik", "Iqbal", "Ansari", "Chaudhry", "Siddiqui", "Rehman", "Shah", "Akhtar", "Baig", "Mirza", "Qureshi", "Javed", "Hussain"];
const FIRMS = ["Traders", "Enterprises", "Industries", "Foods", "Textiles", "Solutions", "Builders", "Motors"];
// Positions in STAGES. Every board column gets leads once a business has 4 or more.
const STAGE_MIX = [0, 1, 2, 3, 0, 1, 0, 2, 3, 0];
const SOURCES = ["Website", "Referral", "Phone", "Walk-in", "Social"];

export function seedSampleData(registry, password) {
  if (registry.directory.has("owner1@example.com")) return false;
  PasswordPolicy.check(password);
  const hash = PasswordHasher.hash(password);

  let state = 42;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const person = () => `${pick(FIRST)} ${pick(LAST)}`;
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  // 5 lakh to 1 crore, most of them on the lower side.
  const value = () => Math.round((500000 + random() ** 2 * 9500000) / 1000) * 1000;

  BUSINESSES.forEach(([name, currency, city, leadCount, userCount], b) => {
    const owner = registry.openBusiness(name, person(), `owner${b + 1}@example.com`, password, { bypassSignupToggle: true });
    const { business, crm, workspace } = registry.get(owner.businessId);
    business.currency = currency;
    business.createdAt = daysAgo(19);
    owner.createdAt = daysAgo(19);

    const team = [];
    for (let u = 1; u < userCount; u += 1) {
      const staff = crm._createUser(person(), `staff${b + 1}.${u}@example.com`, hash, Role.EMPLOYEE, null, { department: "Sales", jobTitle: `Sales Executive, ${city}` });
      staff.createdAt = daysAgo(19 - (u % 5));
      team.push(staff.id);
    }

    for (let i = 0; i < leadCount; i += 1) {
      const contactName = person();
      const company = `${pick(LAST)} ${pick(FIRMS)}`;
      const age = Math.floor(random() * 20);
      const stage = STAGES[STAGE_MIX[i % STAGE_MIX.length]];
      const amount = value();
      const assignee = team[i % team.length];
      workspace.pipeline.addLead(contactName, company, amount, stage, pick(SOURCES), daysAgo(age).slice(0, 10), assignee);
      const contact = workspace.contacts.addContact(contactName, `lead${b + 1}.${i + 1}@example.com`, `+92 300 ${String(1000000 + Math.floor(random() * 8999999))}`, company, assignee);
      contact.createdAt = daysAgo(age);
      if (stage !== "Won") {
        const followUp = workspace.followups.addFollowUp(`Follow up with ${company}`, daysAgo(age - 5).slice(0, 10), contactName, assignee, owner.id);
        followUp.createdAt = daysAgo(age);
        if (age > 5 && random() < 0.5) followUp.complete();
        continue;
      }
      const status = random() < 0.6 ? "paid" : age > 7 ? "overdue" : "sent";
      const invoice = workspace.invoices.addInvoice({ customerName: company, description: "Order confirmed", amount, dueDate: daysAgo(age - 7).slice(0, 10), status, assignedTo: assignee, createdBy: owner.id });
      invoice.createdAt = daysAgo(age);
      invoice.paidAt = status === "paid" ? daysAgo(Math.floor(age / 2)) : null;
    }
  });
  return true;
}
