# Product form design

This folder contains 29 screens for the product form in the admin panel. The screens are a visual reference. The build does not use them.

## Rules

- Use the components from `packages/ui` and the tokens from `packages/design-tokens`.
- The files in `ds/` contain older token values. If a color, a font, a radius or a size differs, the repository tokens win.
- Do not copy the inline styles or the scripts from these files.
- The names, prices and SKU values in the screens are samples.
- The screens show the SKU and the barcode in the main form. The product form shows them only in the closed card "Qo‘shimcha sozlamalar". The server gives a code when the seller types none.
- The HTML files refer to `support.js` and to `/_blob/` images. This folder does not contain them. Values such as `{{x.label}}` come from the script at the end of the same file.

## Screens

| File | Screen | Width |
|---|---|---|
| `Main` | New product, desktop | 1440 |
| `D-Tahrirlash` | Edit a product with 10 variants, desktop | 1440 |
| `T3-Planshet` | New product, tablet | 768 |
| `M1-Yangi` | New product, empty form | 390 |
| `M2-Oddiy` | Simple product, complete form | 390 |
| `M3-Variantli` | 3 colors and 4 sizes | 390 |
| `M4-Tort` | Product in kg with add-ons | 390 |
| `M5-Tahrirlash` | Edit a published product | 390 |
| `V1-Bir` | Variants with 1 attribute | 390 |
| `V2-Uch` | Variants with 3 attributes, list | 390 |
| `S1-Kategoriya` | Create the first category | 390 |
| `S2-Rasmlar` | Images: ready, upload in progress, error | 390 |
| `S3-Xatolar` | Field errors and a taken SKU | 390 |
| `S4-Yarim` | Product saved, 2 prices not saved | 390 |
| `S5-Toqnashuv` | Another employee changed the product (409) | 390 |
| `S6-Limit` | Product limit reached (422) | 390 |
| `S7-Saqlanmoqda` | Save in progress | 390 |
| `S8-Saqlandi` | Product published | 390 |
| `P1-Yuklanish` | Page load in progress | 390 |
| `P2-Internet` | No internet connection | 390 |
| `P3-Topilmadi` | Product not found | 390 |
| `P4-Ruxsat` | No permission | 390 |
| `P5-Korish` | View only, cost price hidden | 390 |
| `D1-Chiqish` | Leave without a save | 390 |
| `D2-Nusxa` | Copy a product with a new SKU | 390 |
| `D3-Arxiv` | Archive a product | 390 |
| `D4-Ochirish` | Delete a draft | 390 |
| `T1-Qorongi` | Dark mode | 390 |
| `T2-Ruscha` | Russian text | 360 |
