# VisionGuard

Industrial defect inspection on MVTec AD: a 15-class product classifier (YOLO11s-cls) picks the
product, a YOLOv8s-seg model (V4) segments defects, a per-category inspection area turns the mask
into an affected-area percentage, and the part is graded PASS / REJECT (Minor / Severe).

| Path                     | Content                                                                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `Product.ipynb`          | Dataset build, V1 training/evaluation, threshold calibration, inspection areas, coverage, V2, V3               |
| `Vision.ipynb`           | Dataset rebuild, final coverage system, V4 lighting model, product classifier                                  |
| `model/`                 | `Vision_V4_best.pt` (defect segmenter) and `Vision_ProductClassifier_best.pt`                                  |
| `webapp/`                | Web app to test the models (FastAPI + HTML/JS)                                                                 |
| `assets/readme/`         | Screenshots and result photos used in this README |
| `webapp/static/samples/` | 30 test images: 1 good + 1 defective per category, none used to train either model (MVTec AD, CC BY-NC-SA 4.0) |

## Run the web app

```bash
pip install -r requirements.txt
python -m uvicorn webapp.server:app --port 8000     # or double-click run_app.bat
```

Open http://127.0.0.1:8000. It starts in a soft dark theme; the sun/moon button switches to soft light. Tabs:

- **Inspect**: upload an image or click one of the 30 test samples, auto/manual category, confidence / severity / IoU sliders, ROI on/off,
  the five-panel visualisation, report, classifier top-5, detections and JSON export.
- **Lighting Test**: the same image under five lighting variants, with a check that the decision stays the same.
- **Batch Evaluation**: **Load 30 test samples** in one click, or add your own images or a whole folder, with confusion matrix, QC metrics, a threshold sweep
  with the recommended threshold, classifier accuracy and CSV export.
- **Models & Pipeline**: loaded models, defaults, ROI strategy per category and the model lineage.

## Test results

VisionGuard was tested on **32 images**: one good and one defective part for each of the 15 product types, plus 2 extra hazelnut photos. **32 of 32 were handled correctly**: right product type and right PASS / REJECT decision.

| Check | Result |
|---|---|
| Product recognised correctly | **32 / 32** |
| Good parts accepted (PASS) | **15 / 15**, no false alarms |
| Defective parts rejected (REJECT) | **15 / 15**, no missed defects |
| Extra hazelnut photos rejected | **2 / 2** |
| Time per image (CPU only, no GPU) | 0.24–0.59 s |

**How the test images were chosen.** The 30 sample images come from the public MVTec AD dataset, but none of them was used to train either model. We re-created the exact data splits used during training to make sure of this, so these are fair, unseen tests. You can find them in `webapp/static/samples/` and run them yourself from the app.

All results below use the default settings: confidence threshold **0.09** and severity threshold **5 %** of the product area.

### 1. Good part → PASS

A good metal nut. The product classifier recognises it (100 %), the green area shows the part of the image that is inspected, and no defect is found, so the part is accepted.

![1. Good part → PASS](assets/readme/screenshots/pass.jpg)

### 2. Small defect → REJECT · Minor

A capsule with a scratch on the printed half. Two small defect regions are found and marked in red. They cover 2.74 % of the capsule, which is below 5 %, so the part is rejected with a **Minor** severity.

![2. Small defect → REJECT · Minor](assets/readme/screenshots/minor.jpg)

### 3. Large defect → REJECT · Severe

A bottle with a large broken rim. The damaged area covers 22.79 % of the bottle, so the part is rejected with a **Severe** severity.

![3. Large defect → REJECT · Severe](assets/readme/screenshots/severe.jpg)

### 4. Lighting robustness

The same cracked hazelnut is checked under five lighting conditions: original, darker, brighter and two contrast curves. The decision stays **REJECT** every time, so on this sample the lighting changes don't affect the result. You can run the same test on any image from the **Lighting Test** tab.

![4. Lighting robustness](assets/readme/screenshots/lighting.jpg)

### 5. Batch evaluation of all 30 samples

All 30 samples checked in one run: 15 defects rejected, 15 good parts accepted, no false alarms and no missed defects. The chart shows how the results would change with a different confidence threshold, and the product classifier scores 30 / 30.

![5. Batch evaluation of all 30 samples](assets/readme/screenshots/batch.jpg)

### 6. All 30 test samples

Each image shows the original part on the left and VisionGuard's result on the right. Defects are outlined in red, with the detection confidence in yellow.

| Product | Good part | Defective part | Result |
|---|---|---|---|
| **bottle** | <img src="assets/readme/results/bottle_good.jpg" width="260"> | <img src="assets/readme/results/bottle_broken_large.jpg" width="260"> | Good → **PASS** ✅<br>Broken large → **REJECT** · Severe ✅<br>Affected area 22.79 %<br>Confidence 92.6 % |
| **cable** | <img src="assets/readme/results/cable_good.jpg" width="260"> | <img src="assets/readme/results/cable_bent_wire.jpg" width="260"> | Good → **PASS** ✅<br>Bent wire → **REJECT** · Severe ✅<br>Affected area 14.36 %<br>Confidence 90.7 % |
| **capsule** | <img src="assets/readme/results/capsule_good.jpg" width="260"> | <img src="assets/readme/results/capsule_scratch.jpg" width="260"> | Good → **PASS** ✅<br>Scratch → **REJECT** · Minor ✅<br>Affected area 2.74 %<br>Confidence 87.0 % |
| **carpet** | <img src="assets/readme/results/carpet_good.jpg" width="260"> | <img src="assets/readme/results/carpet_thread.jpg" width="260"> | Good → **PASS** ✅<br>Thread → **REJECT** · Minor ✅<br>Affected area 4.45 %<br>Confidence 56.6 % |
| **grid** | <img src="assets/readme/results/grid_good.jpg" width="260"> | <img src="assets/readme/results/grid_broken.jpg" width="260"> | Good → **PASS** ✅<br>Broken → **REJECT** · Minor ✅<br>Affected area 1.60 %<br>Confidence 70.9 % |
| **hazelnut** | <img src="assets/readme/results/hazelnut_good.jpg" width="260"> | <img src="assets/readme/results/hazelnut_crack.jpg" width="260"> | Good → **PASS** ✅<br>Crack → **REJECT** · Severe ✅<br>Affected area 8.09 %<br>Confidence 35.0 % |
| **leather** | <img src="assets/readme/results/leather_good.jpg" width="260"> | <img src="assets/readme/results/leather_color.jpg" width="260"> | Good → **PASS** ✅<br>Color → **REJECT** · Minor ✅<br>Affected area 0.44 %<br>Confidence 88.4 % |
| **metal nut** | <img src="assets/readme/results/metal_nut_good.jpg" width="260"> | <img src="assets/readme/results/metal_nut_flip.jpg" width="260"> | Good → **PASS** ✅<br>Flip → **REJECT** · Severe ✅<br>Affected area 98.91 %<br>Confidence 88.2 % |
| **pill** | <img src="assets/readme/results/pill_good.jpg" width="260"> | <img src="assets/readme/results/pill_color.jpg" width="260"> | Good → **PASS** ✅<br>Color → **REJECT** · Minor ✅<br>Affected area 0.42 %<br>Confidence 79.8 % |
| **screw** | <img src="assets/readme/results/screw_good.jpg" width="260"> | <img src="assets/readme/results/screw_scratch_neck.jpg" width="260"> | Good → **PASS** ✅<br>Scratch neck → **REJECT** · Minor ✅<br>Affected area 0.53 %<br>Confidence 84.3 % |
| **tile** | <img src="assets/readme/results/tile_good.jpg" width="260"> | <img src="assets/readme/results/tile_glue_strip.jpg" width="260"> | Good → **PASS** ✅<br>Glue strip → **REJECT** · Severe ✅<br>Affected area 5.56 %<br>Confidence 95.1 % |
| **toothbrush** | <img src="assets/readme/results/toothbrush_good.jpg" width="260"> | <img src="assets/readme/results/toothbrush_defective.jpg" width="260"> | Good → **PASS** ✅<br>Defective → **REJECT** · Severe ✅<br>Affected area 10.17 %<br>Confidence 83.5 % |
| **transistor** | <img src="assets/readme/results/transistor_good.jpg" width="260"> | <img src="assets/readme/results/transistor_cut_lead.jpg" width="260"> | Good → **PASS** ✅<br>Cut lead → **REJECT** · Minor ✅<br>Affected area 3.15 %<br>Confidence 10.1 % |
| **wood** | <img src="assets/readme/results/wood_good.jpg" width="260"> | <img src="assets/readme/results/wood_scratch.jpg" width="260"> | Good → **PASS** ✅<br>Scratch → **REJECT** · Severe ✅<br>Affected area 10.73 %<br>Confidence 58.3 % |
| **zipper** | <img src="assets/readme/results/zipper_good.jpg" width="260"> | <img src="assets/readme/results/zipper_fabric_interior.jpg" width="260"> | Good → **PASS** ✅<br>Fabric interior → **REJECT** · Minor ✅<br>Affected area 1.28 %<br>Confidence 88.4 % |

### 7. Extra photos

Two more defective hazelnuts, from the `images/` folder. Unlike the 30 samples above, we haven't checked whether these photos were part of the training data.

| Photo | Result |
|---|---|
| <img src="assets/readme/results/test.jpg" width="360"> | Hole → **REJECT** · Minor ✅<br>Product: hazelnut (100 %)<br>Affected area 2.21 %<br>Confidence 91.7 % |
| <img src="assets/readme/results/test1.jpg" width="360"> | Crack + hole → **REJECT** · Minor ✅<br>Product: hazelnut (100 %)<br>Affected area 4.93 %<br>Confidence 85.7 % |

### Notes

- **Closest call:** the transistor with a cut lead was detected with 10.09 % confidence, just above the 9 % threshold. Raising the threshold above that would let this defect pass, so we recommend keeping the default.
- **What these tests cover:** the samples come from the MVTec AD dataset, which is shot in a controlled studio setup. Before production use, check results on photos from your own camera and lighting. The **Batch Evaluation** tab is designed for that: load a folder of your images and it reports the accuracy and the best threshold.
- **Image license:** MVTec AD images are CC BY-NC-SA 4.0 (non-commercial use only).

## Rebuild the PDF

```bash
python docs/build_pdf.py
```
