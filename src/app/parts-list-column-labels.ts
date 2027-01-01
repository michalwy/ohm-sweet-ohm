import type { PartsListCategoriesCopy, PartsListColumnLabels } from "@/app/parts-list-columns";

/** The names of the columns of the parts list, the same in every list that shows a part by them (#886). */
export const partsListColumnLabels = {
  categories: "Categories",
  noCategory: "No category",
  manufacturer: "Manufacturer",
  catalogNumber: "Catalog number",
  description: "Description",
  value: "Value",
  source: "Source",
  stock: "Stock",
  reserved: "Reserved",
  allocated: "Allocated",
  available: "Available",
  balance: "Balance",
  planned: "Planned",
  onOrder: "On order",
  inProduction: "In production",
  avgNetCost: "Avg. net cost",
  avgGrossCost: "Avg. gross cost",
  defaultLocation: "Default location",
  createdAt: "Created"
} satisfies PartsListColumnLabels & PartsListCategoriesCopy;
