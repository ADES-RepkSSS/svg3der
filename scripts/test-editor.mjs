import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  appType: 'custom',
  server: { middlewareMode: true },
  logLevel: 'error',
});

try {
  const expression = await server.ssrLoadModule('/src/renderer/editor/expression.ts');
  assert.equal(expression.evaluateExpression('sin(pi/2)', {}), 1);
  assert.equal(expression.evaluateExpression('2^3^2', {}), 512);
  assert.equal(expression.evaluateExpression('clamp(1 + 2*3, 0, 5)', {}), 5);
  assert.throws(() => expression.evaluateExpression('1 + missing', {}), /Unknown variable/);

  const constructors = await server.ssrLoadModule('/src/renderer/editor/constructors.ts');
  const lineA = {
    id: 'a',
    name: 'a',
    type: 'line',
    params: { x1: -1, y1: -1, x2: 1, y2: 1 },
    style: { color: '#ffffff', width: 1, glow: 0, opacity: 1 },
    strokeStyles: {},
  };
  const lineB = {
    id: 'b',
    name: 'b',
    type: 'line',
    params: { x1: -1, y1: 1, x2: 1, y2: -1 },
    style: { color: '#ffffff', width: 1, glow: 0, opacity: 1 },
    strokeStyles: {},
  };
  const hits = constructors.computeIntersectionPoints(
    constructors.buildPrimitiveStrokes(lineA),
    constructors.buildPrimitiveStrokes(lineB),
  );
  assert.equal(hits.length, 1);
  assert.ok(Math.abs(hits[0][0]) < 1e-6 && Math.abs(hits[0][1]) < 1e-6);

  const documentModule = await server.ssrLoadModule('/src/renderer/editor/document.ts');
  const commands = await server.ssrLoadModule('/src/renderer/editor/commands.ts');
  const quickCommands = await server.ssrLoadModule('/src/renderer/editor/quickCommands.ts');
  const evaluator = await server.ssrLoadModule('/src/renderer/editor/evaluate.ts');
  const geometry = await server.ssrLoadModule('/src/renderer/core/geometry.ts');
  const planeOps = await server.ssrLoadModule('/src/renderer/editor/planeOps.ts');
  const planeFrame = await server.ssrLoadModule('/src/renderer/editor/planeFrame.ts');
  const planeIntersections = await server.ssrLoadModule(
    '/src/renderer/editor/planeIntersections.ts',
  );
  const commandScript = await server.ssrLoadModule('/src/renderer/editor/commandScript.ts');
  const projectModule = await server.ssrLoadModule('/src/renderer/editor/project.ts');
  const timelineModule = await server.ssrLoadModule('/src/renderer/editor/timeline.ts');
  const buffer = new geometry.GeometryBuffer();
  const initial = documentModule.createDefaultDocument();

  // Live command hints must not throw for incomplete inputs.
  const hintSamples = [
    '',
    'ci',
    'circle ',
    'circle radius=0.5 ',
    'add ',
    'add rec',
    'set ',
    'style ',
    'segstyle ',
    'group ',
    'group add ',
    'group set ',
    'plane ',
    'plane select ',
    'plane hinge ',
    'chain ',
    'help',
    'not-a-command',
  ];
  for (const sample of hintSamples) {
    const hintState = quickCommands.getCommandHintState(sample, initial, 'plane-main');
    assert.equal(typeof hintState.usage, 'string');
    assert.ok(Array.isArray(hintState.suggestions));
  }
  const circleHint = quickCommands.getCommandHintState('circle ', initial, 'plane-main');
  assert.ok(circleHint.usage.includes('circle'));
  assert.ok((circleHint.detail ?? '').includes('圆'));

  // A new document starts with one empty plane and only plane-reference guides.
  assert.equal(initial.planes.length, 1);
  assert.equal(initial.planes[0].objects.length, 0);
  assert.deepEqual(initial.planes[0].groups, []);

  let result = evaluator.evaluateEditorDocument(buffer, initial, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(result.errors.length, 0, result.errors.join('\n'));
  assert.equal(result.lineSegments, 6, 'one empty plane should only draw its reference frame');

  const addOutcome = commands.executeProgram(
    [
      'add heart name=demoHeart scale=0.62',
      'add rose name=demoRose radius=1.05 petals=5 rotationDeg=20',
      'add guide name=hinge x1=-0.8 y1=-0.4 x2=0.8 y2=0.4',
      'add circle name=ring radius=1.2 segments=96',
    ].join('\n'),
    initial,
    'plane-main',
  );
  assert.equal(addOutcome.error, undefined, addOutcome.error);
  let doc = addOutcome.document;
  assert.equal(doc.planes[0].objects.length, 4);

  const heart = documentModule.findObjectEverywhere(doc, 'demoHeart').object;
  const rose = documentModule.findObjectEverywhere(doc, 'demoRose').object;
  const guide = documentModule.findObjectEverywhere(doc, 'hinge').object;

  // Dependent point on a helper line (GeoGebra-style) follows source geometry.
  const guideStrokes = constructors.buildPrimitiveStrokes(guide);
  const guideFraction = constructors.nearestStrokeFraction(guideStrokes[0], 0.6, 0.1);
  assert.ok(guideFraction);
  let curvePointDoc = documentModule.addCurvePointObject(
    doc,
    'plane-main',
    guide.id,
    0,
    guideFraction.t,
    'onHinge',
  );
  const curvePointObject = documentModule.findObjectEverywhere(curvePointDoc, 'onHinge').object;
  result = evaluator.evaluateEditorDocument(buffer, curvePointDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(result.errors.length, 0, result.errors.join('\n'));
  assert.ok(result.pickSegments.some((segment) => segment.objectId === curvePointObject.id));

  // Heart parameter changes are live and evaluate cleanly.
  let scaled = documentModule.updateObjectParam(doc, 'plane-main', heart.id, 'scale', 0.8);
  result = evaluator.evaluateEditorDocument(buffer, scaled, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(result.errors.length, 0, result.errors.join('\n'));

  // Direct intersection objects use a local anchor and recompute on evaluation.
  const intersections = constructors.computeIntersectionPoints(
    constructors.buildPrimitiveStrokes(heart),
    constructors.buildPrimitiveStrokes(rose),
  );
  assert.ok(intersections.length > 0, 'heart and rose must intersect');
  doc = documentModule.addIntersectionPointObject(
    doc,
    'plane-main',
    heart.id,
    rose.id,
    intersections[0][0],
    intersections[0][1],
    'crossA',
  );
  const intersectionObject = documentModule.findObjectEverywhere(doc, 'crossA').object;
  const pointName = documentModule.uniqueObjectName(doc, 'point');
  let pointDoc = documentModule.addPrimitiveObject(doc, 'plane-main', 'point', pointName);
  const pointObject = pointDoc.planes[0].objects.find((object) => object.name === pointName);
  pointDoc = documentModule.updateObjectParam(pointDoc, 'plane-main', pointObject.id, 'x', 0.15);
  pointDoc = documentModule.updateObjectParam(pointDoc, 'plane-main', pointObject.id, 'y', 0.2);
  doc = documentModule.addPointChainObject(
    pointDoc,
    'plane-main',
    [pointObject.id, intersectionObject.id],
    'polygon',
    2,
    'chainA',
  );
  const chainObject = documentModule.findObjectEverywhere(doc, 'chainA').object;

  result = evaluator.evaluateEditorDocument(buffer, doc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(result.errors.length, 0, result.errors.join('\n'));
  assert.ok(result.pickSegments.some((segment) => segment.objectId === intersectionObject.id));
  assert.ok(result.pickSegments.some((segment) => segment.objectId === chainObject.id));
  assert.ok(result.pickSegments.some((segment) => segment.objectId === pointObject.id));

  // Group creation and group transform (translation/rotation/scale).
  doc = documentModule.addGroup(doc, 'plane-main', [heart.id, rose.id]);
  const group = doc.planes[0].groups[0];
  assert.ok(group);
  let beforeGroup = evaluator.evaluateEditorDocument(buffer, doc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  const heartPointBefore =
    beforeGroup.planeData
      .get('plane-main')
      .strokesByObject.get(heart.id)[0]
      .points[0];
  doc = documentModule.updateGroupField(doc, 'plane-main', group.id, 'rotationDeg', 35);
  doc = documentModule.updateGroupField(doc, 'plane-main', group.id, 'offsetX', 0.3);
  let afterGroup = evaluator.evaluateEditorDocument(buffer, doc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(afterGroup.errors.length, 0, afterGroup.errors.join('\n'));
  const heartPointAfter =
    afterGroup.planeData
      .get('plane-main')
      .strokesByObject.get(heart.id)[0]
      .points[0];
  assert.notDeepEqual(heartPointBefore, heartPointAfter);

  // A helper/line defines a hinged new plane via rotation about that segment.
  const hinged = planeOps.addPlaneFromGuide(doc, 'plane-main', guide.id, 30);
  assert.equal(hinged.document.planes.length, 2);
  result = evaluator.evaluateEditorDocument(buffer, hinged.document, {
    mode: '3d',
    activePlaneId: hinged.planeId,
    selectedStrokes: [],
  });
  assert.equal(result.errors.length, 0, result.errors.join('\n'));

  // Programmatic point-chain command regression.
  const chainOutcome = commands.executeProgram(
    'chain point crossA mode=star step=2 name=chainCmd',
    pointDoc,
    'plane-main',
  );
  assert.equal(chainOutcome.error, undefined, chainOutcome.error);
  assert.ok(documentModule.findObjectEverywhere(chainOutcome.document, 'chainCmd'));

  // Group commands (create / transform / ungroup) and plane hinge command.
  const groupCmdOutcome = commands.executeProgram(
    [
      'group add demoHeart demoRose name=cmdGroup',
      'group set cmdGroup rotationDeg=15 offsetX=0.2',
      'group ungroup cmdGroup',
    ].join('\n'),
    addOutcome.document,
    'plane-main',
  );
  assert.equal(groupCmdOutcome.error, undefined, groupCmdOutcome.error);
  assert.equal(groupCmdOutcome.document.planes[0].groups.length, 0);
  const hingeCmdOutcome = commands.executeProgram(
    'plane hinge hinge angle=45',
    addOutcome.document,
    'plane-main',
  );
  assert.equal(hingeCmdOutcome.error, undefined, hingeCmdOutcome.error);
  assert.equal(hingeCmdOutcome.document.planes.length, 2);

  // Direct drawing commands, added shapes and point-anchored construction.
  const fresh = documentModule.createDefaultDocument();
  const drawOutcome = commands.executeProgram(
    [
      'circle radius=1 name=cmdCircle',
      'ellipse name=cmdEllipse',
      'rectangle width=2 height=1 name=cmdRect',
      'triangle radius=1 name=cmdTri',
      'polygon sides=5 name=cmdPoly',
    ].join('\n'),
    fresh,
    'plane-main',
  );
  assert.equal(drawOutcome.error, undefined, drawOutcome.error);
  assert.ok(documentModule.findObjectEverywhere(drawOutcome.document, 'cmdCircle'));
  assert.ok(documentModule.findObjectEverywhere(drawOutcome.document, 'cmdEllipse'));
  assert.ok(documentModule.findObjectEverywhere(drawOutcome.document, 'cmdRect'));
  assert.ok(documentModule.findObjectEverywhere(drawOutcome.document, 'cmdTri'));
  const cmdPolyObject = documentModule.findObjectEverywhere(drawOutcome.document, 'cmdPoly').object;
  const cornerPoints = drawOutcome.document.planes[0].objects.filter(
    (object) => object.type === 'vertexPoint' && object.params.source === cmdPolyObject.id,
  );
  assert.equal(cornerPoints.length, 5, 'polygon corners should become dependent point objects');
  const polygonSidesChanged = documentModule.updateObjectParam(
    drawOutcome.document,
    'plane-main',
    cmdPolyObject.id,
    'sides',
    4,
  );
  assert.equal(
    polygonSidesChanged.planes[0].objects.filter(
      (object) => object.type === 'vertexPoint' && object.params.source === cmdPolyObject.id,
    ).length,
    4,
  );

  const anchorPointOutcome = commands.executeProgram(
    'point 0.25 -0.75 name=anchorPoint',
    fresh,
    'plane-main',
  );
  assert.equal(anchorPointOutcome.error, undefined, anchorPointOutcome.error);
  const anchorPoint = documentModule.findObjectEverywhere(
    anchorPointOutcome.document,
    'anchorPoint',
  ).object;
  const anchored = commands.executeProgram(
    'circle 0.5 name=anchoredCircle',
    anchorPointOutcome.document,
    'plane-main',
    { selection: [anchorPoint.id] },
  );
  assert.equal(anchored.error, undefined, anchored.error);
  const anchoredCircle = documentModule.findObjectEverywhere(
    anchored.document,
    'anchoredCircle',
  ).object;
  assert.equal(anchoredCircle.type, 'geoCircle');
  assert.equal(anchoredCircle.params.mode, 'centerRadius');
  assert.equal(anchoredCircle.params.a, anchorPoint.id);
  assert.equal(anchoredCircle.params.radius, 0.5);

  // A point on a line splits its rendered logical stroke. The canonical stroke
  // remains stable for dependent point references.
  const splitDoc = commands.executeProgram(
    ['line x1=-2 y1=0 x2=2 y2=0 name=splitLine', 'point x=0 y=0 name=splitPoint'].join('\n'),
    fresh,
    'plane-main',
  );
  assert.equal(splitDoc.error, undefined, splitDoc.error);
  const splitEvaluation = evaluator.evaluateEditorDocument(buffer, splitDoc.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(splitEvaluation.errors.length, 0, splitEvaluation.errors.join('\n'));
  const splitLineObject = documentModule.findObjectEverywhere(
    splitDoc.document,
    'splitLine',
  ).object;
  const splitPlane = splitEvaluation.planeData.get('plane-main');
  assert.equal(splitPlane.strokesByObject.get(splitLineObject.id).length, 1);
  assert.equal(splitPlane.renderStrokesByObject.get(splitLineObject.id).length, 2);
  const cleanSegments = evaluator.evaluateEditorDocument(buffer, splitDoc.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    includeGuides: false,
  });
  const oneGuideSegment = commands.executeProgram(
    'segstyle splitLine 1 guide=true',
    splitDoc.document,
    'plane-main',
  );
  assert.equal(oneGuideSegment.error, undefined, oneGuideSegment.error);
  const cleanSegmentsWithGuide = evaluator.evaluateEditorDocument(
    buffer,
    oneGuideSegment.document,
    {
      mode: '2d',
      activePlaneId: 'plane-main',
      selectedStrokes: [],
      includeGuides: false,
    },
  );
  assert.equal(
    cleanSegments.lineSegments - cleanSegmentsWithGuide.lineSegments,
    1,
    'per-segment guide flag should hide exactly the flagged line piece in preview/render',
  );

  // Guide styling is per style override and is removed from preview/final evaluation.
  const guideStyled = commands.executeProgram(
    [
      'line x1=-1 y1=0 x2=1 y2=0 name=guideLine',
      'style guideLine guide=true',
    ].join('\n'),
    fresh,
    'plane-main',
  );
  assert.equal(guideStyled.error, undefined, guideStyled.error);
  const guideCount = evaluator.evaluateEditorDocument(buffer, guideStyled.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.ok(guideCount.lineSegments > 6, 'guide line should be visible while editing');
  const cleanGuide = evaluator.evaluateEditorDocument(buffer, guideStyled.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    includeGuides: false,
  });
  assert.equal(cleanGuide.lineSegments, 0, 'guides and plane helpers must be hidden in preview/render');

  // Point-set chains are valid intersection sources.
  const chainIntersectionDoc = commands.executeProgram(
    [
      'line x1=-1 y1=-1 x2=1 y2=1 name=pcLine',
      'point x=-1 y=-1 name=pcA',
      'point x=0 y=1 name=pcB',
      'point x=1 y=-1 name=pcC',
      'chain pcA pcB pcC mode=polygon name=pcChain',
      'intersect pcChain pcLine name=pcHits',
    ].join('\n'),
    fresh,
    'plane-main',
  );
  assert.equal(chainIntersectionDoc.error, undefined, chainIntersectionDoc.error);
  const pcHits = documentModule.findObjectEverywhere(chainIntersectionDoc.document, 'pcHits').object;
  assert.ok(pcHits);

  // Serialize / parse round trip, including groups.
  const payload = projectModule.serializeProject(
    doc,
    'plane-main',
    '2d',
    { zoom: 1.25, panX: 0.1, panY: -0.2, yawOffset: 0, elevationOffset: 0 },
  );
  const parsed = projectModule.parseProject(payload);
  assert.equal(parsed.document.planes.length, doc.planes.length);
  assert.equal(parsed.document.planes[0].objects.length, doc.planes[0].objects.length);
  assert.equal(parsed.document.planes[0].groups.length, doc.planes[0].groups.length);
  assert.equal(parsed.view.zoom, 1.25);

  // --- Selection-driven dynamic geometry (ruler-and-compass style) ---------
  let geometryDoc = documentModule.createDefaultDocument();
  const pointsOutcome = commands.executeProgram(
    [
      'point -1 0 name=gA',
      'point 1 0 name=gB',
      'point 0 1 name=gC',
      'point 0 -1 name=gD',
    ].join('\n'),
    geometryDoc,
    'plane-main',
  );
  assert.equal(pointsOutcome.error, undefined, pointsOutcome.error);
  geometryDoc = pointsOutcome.document;
  const gA = documentModule.findObjectEverywhere(geometryDoc, 'gA').object;
  const gB = documentModule.findObjectEverywhere(geometryDoc, 'gB').object;
  const gC = documentModule.findObjectEverywhere(geometryDoc, 'gC').object;
  const gD = documentModule.findObjectEverywhere(geometryDoc, 'gD').object;

  const madeLine = commands.executeProgram(
    'line name=gLine',
    geometryDoc,
    'plane-main',
    { selection: [gA.id, gB.id] },
  );
  assert.equal(madeLine.error, undefined, madeLine.error);
  geometryDoc = madeLine.document;
  const madeRay = commands.executeProgram(
    'ray name=gRay',
    geometryDoc,
    'plane-main',
    { selection: [gA.id, gB.id] },
  );
  assert.equal(madeRay.error, undefined, madeRay.error);
  geometryDoc = madeRay.document;
  const madeSegment = commands.executeProgram(
    'segment name=gSegment',
    geometryDoc,
    'plane-main',
    { selection: [gA.id, gB.id] },
  );
  assert.equal(madeSegment.error, undefined, madeSegment.error);
  geometryDoc = madeSegment.document;
  const angleLine = commands.executeProgram(
    'line 30 name=gAngleLine',
    geometryDoc,
    'plane-main',
    { selection: [gA.id] },
  );
  assert.equal(angleLine.error, undefined, angleLine.error);
  geometryDoc = angleLine.document;
  const polarSegment = commands.executeProgram(
    'segment 2 45 name=gPolar',
    geometryDoc,
    'plane-main',
    { selection: [gB.id] },
  );
  assert.equal(polarSegment.error, undefined, polarSegment.error);
  geometryDoc = polarSegment.document;

  const gLine = documentModule.findObjectEverywhere(geometryDoc, 'gLine').object;
  const gRay = documentModule.findObjectEverywhere(geometryDoc, 'gRay').object;
  const gSegment = documentModule.findObjectEverywhere(geometryDoc, 'gSegment').object;
  const gAngleLine = documentModule.findObjectEverywhere(geometryDoc, 'gAngleLine').object;
  const gPolar = documentModule.findObjectEverywhere(geometryDoc, 'gPolar').object;
  assert.equal(gLine.type, 'geoLine');
  assert.equal(gRay.type, 'geoRay');
  assert.equal(gSegment.type, 'geoSegment');
  let geoEval = evaluator.evaluateEditorDocument(buffer, geometryDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(geoEval.errors.length, 0, geoEval.errors.join('\n'));
  let geoPlane = geoEval.planeData.get('plane-main');
  let gLineAnalytic = geoPlane.analyticByObject
    .get(gLine.id)
    .find((curve) => curve.kind === 'line');
  assert.deepEqual(
    [Number(gLineAnalytic.origin[0].toFixed(12)), Number(gLineAnalytic.origin[1].toFixed(12))],
    [-1, 0],
  );
  assert.ok(Math.abs(gLineAnalytic.tMax - gLineAnalytic.tMin) > 1e12);
  const gRayAnalytic = geoPlane.analyticByObject
    .get(gRay.id)
    .find((curve) => curve.kind === 'line');
  assert.equal(gRayAnalytic.tMin, 0);
  assert.equal(gRayAnalytic.tMax, Number.POSITIVE_INFINITY);
  const gSegmentAnalytic = geoPlane.analyticByObject
    .get(gSegment.id)
    .find((curve) => curve.kind === 'line');
  assert.ok(Math.abs(gSegmentAnalytic.tMax - 2) < 1e-9);
  const gAngleAnalytic = geoPlane.analyticByObject
    .get(gAngleLine.id)
    .find((curve) => curve.kind === 'line');
  assert.ok(Math.abs(gAngleAnalytic.direction[0] - Math.cos(Math.PI / 6)) < 1e-9);
  assert.ok(Math.abs(gAngleAnalytic.direction[1] - Math.sin(Math.PI / 6)) < 1e-9);
  const gPolarAnalytic = geoPlane.analyticByObject
    .get(gPolar.id)
    .find((curve) => curve.kind === 'line');
  assert.ok(Math.abs(gPolarAnalytic.tMax - 2) < 1e-9);
  assert.ok(Math.abs(gPolarAnalytic.direction[0] - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(gPolarAnalytic.direction[1] - Math.SQRT1_2) < 1e-9);

  // Moving a free point changes every dependent construction.
  geometryDoc = documentModule.updateObjectParam(geometryDoc, 'plane-main', gA.id, 'x', -3);
  geoEval = evaluator.evaluateEditorDocument(buffer, geometryDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(geoEval.errors.length, 0, geoEval.errors.join('\n'));
  geoPlane = geoEval.planeData.get('plane-main');
  gLineAnalytic = geoPlane.analyticByObject
    .get(gLine.id)
    .find((curve) => curve.kind === 'line');
  assert.deepEqual(
    [Number(gLineAnalytic.origin[0].toFixed(12)), Number(gLineAnalytic.origin[1].toFixed(12))],
    [-3, 0],
  );
  const movedSegment = geoPlane.analyticByObject
    .get(gSegment.id)
    .find((curve) => curve.kind === 'line');
  assert.ok(Math.abs(movedSegment.tMax - 4) < 1e-9);

  // Circle constructions: three-point, diameter, centre-through, centre-radius,
  // center-radius-segment and radius-segment modes stay dynamic.
  let circleDoc = commands.executeProgram(
    ['circle name=gCircum'].join('\n'),
    geometryDoc,
    'plane-main',
    { selection: [gA.id, gB.id, gC.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle name=gDiameter',
    circleDoc.document,
    'plane-main',
    { selection: [gA.id, gB.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle center name=gCenterThrough',
    circleDoc.document,
    'plane-main',
    { selection: [gA.id, gB.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle through name=gThroughCenter',
    circleDoc.document,
    'plane-main',
    { selection: [gA.id, gB.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle 2 name=gCenterRadius',
    circleDoc.document,
    'plane-main',
    { selection: [gA.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  const through2ChoiceOutcome = commands.executeProgram(
    'circle 2 name=gThrough2Radius',
    circleDoc.document,
    'plane-main',
    { selection: [gA.id, gC.id] },
  );
  assert.equal(through2ChoiceOutcome.error, undefined, through2ChoiceOutcome.error);
  assert.equal(through2ChoiceOutcome.choices?.length, 2);
  assert.ok(through2ChoiceOutcome.choices[0].label.includes('上'));
  assert.ok(through2ChoiceOutcome.choices[1].label.includes('下'));
  assert.equal(
    documentModule.findObjectEverywhere(through2ChoiceOutcome.document, 'gThrough2Radius'),
    undefined,
  );
  circleDoc = commands.executeProgram(
    'circle 2 name=gThrough2Radius',
    through2ChoiceOutcome.document,
    'plane-main',
    { selection: [gA.id, gC.id], choice: 'left' },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle diameter name=gSegDiameter',
    circleDoc.document,
    'plane-main',
    { selection: [gSegment.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle radius name=gSegRadius',
    circleDoc.document,
    'plane-main',
    { selection: [gSegment.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle center name=gCenterSegRadius',
    circleDoc.document,
    'plane-main',
    { selection: [gB.id, gSegment.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);
  circleDoc = commands.executeProgram(
    'circle left name=gThrough2SegRadius',
    circleDoc.document,
    'plane-main',
    { selection: [gA.id, gC.id, gSegment.id] },
  );
  assert.equal(circleDoc.error, undefined, circleDoc.error);

  const circum = documentModule.findObjectEverywhere(circleDoc.document, 'gCircum').object;
  const diameter = documentModule.findObjectEverywhere(circleDoc.document, 'gDiameter').object;
  const centerThrough = documentModule.findObjectEverywhere(circleDoc.document, 'gCenterThrough').object;
  const throughCenter = documentModule.findObjectEverywhere(circleDoc.document, 'gThroughCenter').object;
  const centerRadius = documentModule.findObjectEverywhere(circleDoc.document, 'gCenterRadius').object;
  const through2Radius = documentModule.findObjectEverywhere(circleDoc.document, 'gThrough2Radius').object;
  const segDiameter = documentModule.findObjectEverywhere(circleDoc.document, 'gSegDiameter').object;
  const segRadius = documentModule.findObjectEverywhere(circleDoc.document, 'gSegRadius').object;
  const centerSegRadius = documentModule.findObjectEverywhere(circleDoc.document, 'gCenterSegRadius').object;
  const through2SegRadius = documentModule.findObjectEverywhere(circleDoc.document, 'gThrough2SegRadius').object;
  const circleIds = [
    circum,
    diameter,
    centerThrough,
    throughCenter,
    centerRadius,
    through2Radius,
    segDiameter,
    segRadius,
    centerSegRadius,
    through2SegRadius,
  ];
  for (const circle of circleIds) assert.equal(circle.type, 'geoCircle');
  const circleEval = evaluator.evaluateEditorDocument(buffer, circleDoc.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(circleEval.errors.length, 0, circleEval.errors.join('\n'));
  const circlePlane = circleEval.planeData.get('plane-main');
  const circleAnalytic = (id) => {
    const curve = circlePlane.analyticByObject
      .get(id)
      .find((candidate) => candidate.kind === 'circle');
    assert.ok(curve, `missing analytic circle for ${id}`);
    return curve;
  };
  const circumCircle = circleAnalytic(circum.id);
  assert.ok(Math.abs(circumCircle.radius - Math.sqrt(5)) < 1e-9);
  assert.ok(Math.abs(circumCircle.center[0] + 1) < 1e-9);
  assert.ok(Math.abs(circumCircle.center[1] + 1) < 1e-9);
  const diameterCircle = circleAnalytic(diameter.id);
  assert.ok(Math.abs(diameterCircle.center[0] + 1) < 1e-9);
  assert.equal(centerThrough.params.a, gA.id);
  assert.equal(centerThrough.params.b, gB.id);
  assert.equal(throughCenter.params.a, gB.id);
  assert.equal(throughCenter.params.b, gA.id);
  assert.ok(Math.abs(circleAnalytic(centerRadius.id).radius - 2) < 1e-9);
  assert.ok(Math.abs(circleAnalytic(through2Radius.id).radius - 2) < 1e-9);
  const segDiameterCircle = circleAnalytic(segDiameter.id);
  const segmentLength = Math.hypot(1 - -3, 0);
  assert.ok(Math.abs(segDiameterCircle.radius - segmentLength / 2) < 1e-9);
  assert.ok(Math.abs(circleAnalytic(segRadius.id).radius - segmentLength) < 1e-9);
  assert.ok(Math.abs(circleAnalytic(centerSegRadius.id).radius - segmentLength) < 1e-9);
  assert.equal(through2SegRadius.params.mode, 'through2SegmentRadius');
  assert.ok(Math.abs(circleAnalytic(through2SegRadius.id).radius - segmentLength) < 1e-9);

  // Symmetry: reflected points/objects are dependent on the source and axis.
  let symmetryDoc = documentModule.createDefaultDocument();
  symmetryDoc = commands.executeProgram(
    [
      'point 0 -2 name=sA',
      'point 0 2 name=sB',
      'point 1 0 name=sP',
    ].join('\n'),
    symmetryDoc,
    'plane-main',
  ).document;
  const sA = documentModule.findObjectEverywhere(symmetryDoc, 'sA').object;
  const sB = documentModule.findObjectEverywhere(symmetryDoc, 'sB').object;
  const sP = documentModule.findObjectEverywhere(symmetryDoc, 'sP').object;
  const axisOutcome = commands.executeProgram('line name=sAxis', symmetryDoc, 'plane-main', {
    selection: [sA.id, sB.id],
  });
  assert.equal(axisOutcome.error, undefined, axisOutcome.error);
  symmetryDoc = axisOutcome.document;
  const sAxis = documentModule.findObjectEverywhere(symmetryDoc, 'sAxis').object;
  const mirrorOutcome = commands.executeProgram('mirror name=sMirrorPoint', symmetryDoc, 'plane-main', {
    selection: [sAxis.id, sP.id],
  });
  assert.equal(mirrorOutcome.error, undefined, mirrorOutcome.error);
  symmetryDoc = mirrorOutcome.document;
  const sMirrorPoint = documentModule.findObjectEverywhere(symmetryDoc, 'sMirrorPoint').object;
  let symmetryEval = evaluator.evaluateEditorDocument(buffer, symmetryDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(symmetryEval.errors.length, 0, symmetryEval.errors.join('\n'));
  let symmetryPlane = symmetryEval.planeData.get('plane-main');
  const symmetryCircleOutcome = commands.executeProgram(
    'circle 1 name=sCircle',
    symmetryDoc,
    'plane-main',
    { selection: [sP.id] },
  );
  assert.equal(symmetryCircleOutcome.error, undefined, symmetryCircleOutcome.error);
  symmetryDoc = symmetryCircleOutcome.document;
  const sCircle = documentModule.findObjectEverywhere(symmetryDoc, 'sCircle').object;
  const mirroredCircleOutcome = commands.executeProgram(
    'mirror name=sCircleMirror',
    symmetryDoc,
    'plane-main',
    { selection: [sAxis.id, sCircle.id] },
  );
  assert.equal(mirroredCircleOutcome.error, undefined, mirroredCircleOutcome.error);
  symmetryDoc = mirroredCircleOutcome.document;
  const sCircleMirror = documentModule.findObjectEverywhere(
    symmetryDoc,
    'sCircleMirror',
  ).object;
  assert.equal(sCircleMirror.type, 'geoMirror');
  symmetryEval = evaluator.evaluateEditorDocument(buffer, symmetryDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(symmetryEval.errors.length, 0, symmetryEval.errors.join('\n'));
  symmetryPlane = symmetryEval.planeData.get('plane-main');
  let mirroredCircleAnalytic = symmetryPlane.analyticByObject
    .get(sCircleMirror.id)
    .find((curve) => curve.kind === 'circle');
  assert.ok(mirroredCircleAnalytic, 'mirrored circle analytic missing');
  assert.ok(Math.abs(mirroredCircleAnalytic.center[0] + 1) < 1e-9);
  assert.ok(Math.abs(mirroredCircleAnalytic.center[1]) < 1e-9);
  assert.ok(Math.abs(mirroredCircleAnalytic.radius - 1) < 1e-9);

  // sP is at (1,0) and sAxis is x=0, so the mirrored point must be (-1,0).
  symmetryDoc = documentModule.updateObjectParam(symmetryDoc, 'plane-main', sP.id, 'x', 2);
  symmetryEval = evaluator.evaluateEditorDocument(buffer, symmetryDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  symmetryPlane = symmetryEval.planeData.get('plane-main');
  const mirroredPointCoord = symmetryPlane.pointCoordsByObject.get(sMirrorPoint.id);
  assert.ok(mirroredPointCoord, 'mirror point did not evaluate');
  assert.ok(Math.abs(mirroredPointCoord[0] + 2) < 1e-9);
  assert.ok(Math.abs(mirroredPointCoord[1]) < 1e-9);
  mirroredCircleAnalytic = symmetryPlane.analyticByObject
    .get(sCircleMirror.id)
    .find((curve) => curve.kind === 'circle');
  assert.ok(Math.abs(mirroredCircleAnalytic.center[0] + 2) < 1e-9);

  // Symmetric circles: exact analytic circle intersections must produce the
  // exact common chord on x=0, independent of tessellation.
  let precisionDoc = documentModule.createDefaultDocument();
  precisionDoc = commands.executeProgram(
    [
      'point -1 0 name=pC1',
      'point 1 0 name=pC2',
    ].join('\n'),
    precisionDoc,
    'plane-main',
  ).document;
  const pC1 = documentModule.findObjectEverywhere(precisionDoc, 'pC1').object;
  const pC2 = documentModule.findObjectEverywhere(precisionDoc, 'pC2').object;
  const circle1Outcome = commands.executeProgram(
    'circle 2 name=pCircle1',
    precisionDoc,
    'plane-main',
    { selection: [pC1.id] },
  );
  precisionDoc = circle1Outcome.document;
  const circle2Outcome = commands.executeProgram(
    'circle 2 name=pCircle2',
    precisionDoc,
    'plane-main',
    { selection: [pC2.id] },
  );
  precisionDoc = circle2Outcome.document;
  const pCircle1 = documentModule.findObjectEverywhere(precisionDoc, 'pCircle1').object;
  const pCircle2 = documentModule.findObjectEverywhere(precisionDoc, 'pCircle2').object;
  const sqrt3 = Math.sqrt(3);
  const intersectionOutcome = commands.executeProgram(
    'intersection',
    precisionDoc,
    'plane-main',
    { selection: [pCircle1.id, pCircle2.id] },
  );
  assert.equal(intersectionOutcome.error, undefined, intersectionOutcome.error);
  assert.equal(intersectionOutcome.createdObjects?.length, 2);
  precisionDoc = intersectionOutcome.document;
  const pTop = documentModule.findObjectEverywhere(
    precisionDoc,
    intersectionOutcome.createdObjects[0].objectId,
  ).object;
  const pBottom = documentModule.findObjectEverywhere(
    precisionDoc,
    intersectionOutcome.createdObjects[1].objectId,
  ).object;
  const precisionEval = evaluator.evaluateEditorDocument(buffer, precisionDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(precisionEval.errors.length, 0, precisionEval.errors.join('\n'));
  const precisionPlane = precisionEval.planeData.get('plane-main');
  const topCoord = precisionPlane.pointCoordsByObject.get(pTop.id);
  const bottomCoord = precisionPlane.pointCoordsByObject.get(pBottom.id);
  assert.ok(topCoord && bottomCoord);
  assert.ok(Math.abs(topCoord[0]) < 1e-12);
  assert.ok(Math.abs(bottomCoord[0]) < 1e-12);
  assert.ok(Math.abs(topCoord[1] - sqrt3) < 1e-12);
  assert.ok(Math.abs(bottomCoord[1] + sqrt3) < 1e-12);
  const chordOutcome = commands.executeProgram(
    'line name=pChord',
    precisionDoc,
    'plane-main',
    { selection: [pTop.id, pBottom.id] },
  );
  assert.equal(chordOutcome.error, undefined, chordOutcome.error);
  const chordEval = evaluator.evaluateEditorDocument(buffer, chordOutcome.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(chordEval.errors.length, 0, chordEval.errors.join('\n'));
  const chord = documentModule.findObjectEverywhere(chordOutcome.document, 'pChord').object;
  const chordAnalytic = chordEval.planeData
    .get('plane-main')
    .analyticByObject.get(chord.id)
    .find((curve) => curve.kind === 'line');
  assert.ok(Math.abs(chordAnalytic.direction[0]) < 1e-12);
  // x=0 line: distance of the origin from the line is exactly zero.
  const originDistance = Math.abs(
    chordAnalytic.origin[0] * chordAnalytic.direction[1] -
      chordAnalytic.origin[1] * chordAnalytic.direction[0],
  );
  assert.ok(originDistance < 1e-12);

  // The same exact-intersection path must apply to old free circles as well.
  const freeCircleDoc = commands.executeProgram(
    [
      'add circle name=freeC1 cx=-1 cy=0 radius=2',
      'add circle name=freeC2 cx=1 cy=0 radius=2',
    ].join('\n'),
    documentModule.createDefaultDocument(),
    'plane-main',
  );
  assert.equal(freeCircleDoc.error, undefined, freeCircleDoc.error);
  const freeC1 = documentModule.findObjectEverywhere(freeCircleDoc.document, 'freeC1').object;
  const freeC2 = documentModule.findObjectEverywhere(freeCircleDoc.document, 'freeC2').object;
  const freeIntersections = commands.executeProgram(
    'intersection',
    freeCircleDoc.document,
    'plane-main',
    { selection: [freeC1.id, freeC2.id] },
  );
  assert.equal(freeIntersections.error, undefined, freeIntersections.error);
  assert.equal(freeIntersections.createdObjects?.length, 2);
  const freeIntersectionEval = evaluator.evaluateEditorDocument(
    buffer,
    freeIntersections.document,
    { mode: '2d', activePlaneId: 'plane-main', selectedStrokes: [] },
  );
  assert.equal(freeIntersectionEval.errors.length, 0, freeIntersectionEval.errors.join('\n'));
  const freeIntersectionPlane = freeIntersectionEval.planeData.get('plane-main');
  for (const created of freeIntersections.createdObjects) {
    const coordinate = freeIntersectionPlane.pointCoordsByObject.get(created.objectId);
    assert.ok(coordinate);
    assert.ok(Math.abs(coordinate[0]) < 1e-12);
    assert.ok(Math.abs(Math.abs(coordinate[1]) - sqrt3) < 1e-12);
  }

  // Ambiguous constructions must present the solutions instead of silently
  // choosing one side.
  let sideDoc = documentModule.createDefaultDocument();
  sideDoc = commands.executeProgram(
    ['point 0 0 name=sa', 'point 1 0 name=sb'].join('\n'),
    sideDoc,
    'plane-main',
  ).document;
  const sa = documentModule.findObjectEverywhere(sideDoc, 'sa').object;
  const sb = documentModule.findObjectEverywhere(sideDoc, 'sb').object;
  const sideChoices = commands.executeProgram(
    'circle 1.2 name=sideCircle',
    sideDoc,
    'plane-main',
    { selection: [sa.id, sb.id] },
  );
  assert.equal(sideChoices.error, undefined, sideChoices.error);
  assert.equal(sideChoices.choices?.length, 2);
  // Horizontal A→B: the two solutions are above/below, not "left/right".
  assert.ok(sideChoices.choices[0].label.includes('上'));
  assert.ok(sideChoices.choices[1].label.includes('下'));
  assert.equal(
    documentModule.findObjectEverywhere(sideChoices.document, 'sideCircle'),
    undefined,
  );
  const sideLeft = commands.executeProgram(
    'circle 1.2 name=sideLeft',
    sideDoc,
    'plane-main',
    { selection: [sa.id, sb.id], choice: 'left' },
  );
  assert.equal(sideLeft.error, undefined, sideLeft.error);
  assert.equal(sideLeft.repeatChoice, 'left');
  const sideRight = commands.executeProgram(
    'circle 1.2 name=sideRight',
    sideDoc,
    'plane-main',
    { selection: [sa.id, sb.id], choice: 'right' },
  );
  assert.equal(sideRight.error, undefined, sideRight.error);
  assert.equal(sideRight.repeatChoice, 'right');
  const sideLeftCircle = documentModule.findObjectEverywhere(sideLeft.document, 'sideLeft').object;
  const sideRightCircle = documentModule.findObjectEverywhere(sideRight.document, 'sideRight').object;
  const sideLeftEval = evaluator.evaluateEditorDocument(buffer, sideLeft.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  const sideRightEval = evaluator.evaluateEditorDocument(buffer, sideRight.document, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  const sideLeftAnalytic = sideLeftEval.planeData
    .get('plane-main')
    .analyticByObject.get(sideLeftCircle.id)
    .find((curve) => curve.kind === 'circle');
  const sideRightAnalytic = sideRightEval.planeData
    .get('plane-main')
    .analyticByObject.get(sideRightCircle.id)
    .find((curve) => curve.kind === 'circle');
  assert.ok(sideLeftAnalytic.center[1] > 0);
  assert.ok(sideRightAnalytic.center[1] < 0);
  assert.ok(Math.abs(sideLeftAnalytic.radius - 1.2) < 1e-9);
  assert.ok(Math.abs(sideRightAnalytic.radius - 1.2) < 1e-9);
  // Vertical and diagonal AB use orientation-aware side names.
  let sideLabelDoc = documentModule.createDefaultDocument();
  sideLabelDoc = commands.executeProgram(
    ['point 0 0 name=vA', 'point 0 1 name=vB'].join('\n'),
    sideLabelDoc,
    'plane-main',
  ).document;
  const vA = documentModule.findObjectEverywhere(sideLabelDoc, 'vA').object;
  const vB = documentModule.findObjectEverywhere(sideLabelDoc, 'vB').object;
  const verticalChoices = commands.executeProgram(
    'circle 1.2',
    sideLabelDoc,
    'plane-main',
    { selection: [vA.id, vB.id] },
  );
  assert.ok(verticalChoices.choices?.[0].label.includes('左'));
  assert.ok(verticalChoices.choices?.[1].label.includes('右'));
  let diagonalDoc = documentModule.createDefaultDocument();
  diagonalDoc = commands.executeProgram(
    ['point 0 0 name=dA', 'point 1 1 name=dB'].join('\n'),
    diagonalDoc,
    'plane-main',
  ).document;
  const dA = documentModule.findObjectEverywhere(diagonalDoc, 'dA').object;
  const dB = documentModule.findObjectEverywhere(diagonalDoc, 'dB').object;
  const diagonalChoices = commands.executeProgram(
    'circle 1.2',
    diagonalDoc,
    'plane-main',
    { selection: [dA.id, dB.id] },
  );
  assert.ok(diagonalChoices.choices?.[0].label.includes('左上'));
  assert.ok(diagonalChoices.choices?.[1].label.includes('右下'));

  // Rectangle command modes: centre+size, diagonal, side+height (with side
  // choice), and 3-point construction.
  const bboxOfObject = (evaluated, objectId) => {
    const strokes = evaluated.planeData.get('plane-main').strokesByObject.get(objectId) ?? [];
    const points = strokes.flatMap((stroke) => stroke.points);
    return {
      minX: Math.min(...points.map((point) => point[0])),
      maxX: Math.max(...points.map((point) => point[0])),
      minY: Math.min(...points.map((point) => point[1])),
      maxY: Math.max(...points.map((point) => point[1])),
    };
  };
  let rectDoc = documentModule.createDefaultDocument();
  rectDoc = commands.executeProgram(
    [
      'point 0 0 name=rA',
      'point 2 0 name=rB',
      'point 1 1 name=rC',
      'point 3 2 name=rDiag',
    ].join('\n'),
    rectDoc,
    'plane-main',
  ).document;
  const rA = documentModule.findObjectEverywhere(rectDoc, 'rA').object;
  const rB = documentModule.findObjectEverywhere(rectDoc, 'rB').object;
  const rC = documentModule.findObjectEverywhere(rectDoc, 'rC').object;
  const rDiag = documentModule.findObjectEverywhere(rectDoc, 'rDiag').object;
  const rectCenterOutcome = commands.executeProgram(
    'rectangle 4 2 name=rectCenter',
    rectDoc,
    'plane-main',
    { selection: [rA.id] },
  );
  assert.equal(rectCenterOutcome.error, undefined, rectCenterOutcome.error);
  rectDoc = rectCenterOutcome.document;
  const rectDiagOutcome = commands.executeProgram(
    'rectangle name=rectDiag',
    rectDoc,
    'plane-main',
    { selection: [rA.id, rDiag.id] },
  );
  assert.equal(rectDiagOutcome.error, undefined, rectDiagOutcome.error);
  rectDoc = rectDiagOutcome.document;
  const rectSideChoices = commands.executeProgram(
    'rectangle 1 name=rectSideLeft',
    rectDoc,
    'plane-main',
    { selection: [rA.id, rB.id] },
  );
  assert.equal(rectSideChoices.error, undefined, rectSideChoices.error);
  assert.equal(rectSideChoices.choices?.length, 2);
  assert.ok(rectSideChoices.choices[0].label.includes('上'));
  assert.ok(rectSideChoices.choices[1].label.includes('下'));
  assert.equal(
    documentModule.findObjectEverywhere(rectSideChoices.document, 'rectSideLeft'),
    undefined,
  );
  rectDoc = commands.executeProgram(
    'rectangle 1 name=rectSideLeft',
    rectDoc,
    'plane-main',
    { selection: [rA.id, rB.id], choice: 'left' },
  ).document;
  rectDoc = commands.executeProgram(
    'rectangle 1 right name=rectSideRight',
    rectDoc,
    'plane-main',
    { selection: [rA.id, rB.id] },
  ).document;
  rectDoc = commands.executeProgram(
    'rectangle name=rectThree',
    rectDoc,
    'plane-main',
    { selection: [rA.id, rB.id, rC.id] },
  ).document;
  const rectCenter = documentModule.findObjectEverywhere(rectDoc, 'rectCenter').object;
  const rectDiag = documentModule.findObjectEverywhere(rectDoc, 'rectDiag').object;
  const rectSideLeft = documentModule.findObjectEverywhere(rectDoc, 'rectSideLeft').object;
  const rectSideRight = documentModule.findObjectEverywhere(rectDoc, 'rectSideRight').object;
  const rectThree = documentModule.findObjectEverywhere(rectDoc, 'rectThree').object;
  const rectEval = evaluator.evaluateEditorDocument(buffer, rectDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(rectEval.errors.length, 0, rectEval.errors.join('\n'));
  const rectCenterBox = bboxOfObject(rectEval, rectCenter.id);
  assert.deepEqual(
    [rectCenterBox.minX, rectCenterBox.maxX, rectCenterBox.minY, rectCenterBox.maxY].map((v) =>
      Number(v.toFixed(9)),
    ),
    [-2, 2, -1, 1],
  );
  const rectDiagBox = bboxOfObject(rectEval, rectDiag.id);
  assert.deepEqual(
    [rectDiagBox.minX, rectDiagBox.maxX, rectDiagBox.minY, rectDiagBox.maxY].map((v) =>
      Number(v.toFixed(9)),
    ),
    [0, 3, 0, 2],
  );
  const rectSideLeftBox = bboxOfObject(rectEval, rectSideLeft.id);
  assert.deepEqual(
    [rectSideLeftBox.minX, rectSideLeftBox.maxX, rectSideLeftBox.minY, rectSideLeftBox.maxY].map((v) =>
      Number(v.toFixed(9)),
    ),
    [0, 2, 0, 1],
  );
  const rectSideRightBox = bboxOfObject(rectEval, rectSideRight.id);
  assert.deepEqual(
    [rectSideRightBox.minX, rectSideRightBox.maxX, rectSideRightBox.minY, rectSideRightBox.maxY].map((v) =>
      Number(v.toFixed(9)),
    ),
    [0, 2, -1, 0],
  );
  const rectThreeBox = bboxOfObject(rectEval, rectThree.id);
  assert.deepEqual(
    [rectThreeBox.minX, rectThreeBox.maxX, rectThreeBox.minY, rectThreeBox.maxY].map((v) =>
      Number(v.toFixed(9)),
    ),
    [0, 2, 0, 1],
  );
  assert.equal(rectCenter.params.mode, 'centerSize');
  assert.equal(rectDiag.params.mode, 'diagonal');
  assert.equal(rectSideLeft.params.mode, 'sideHeight');
  assert.equal(rectSideLeft.params.side, 1);
  assert.equal(rectSideRight.params.side, -1);
  assert.equal(rectThree.params.mode, 'sidePoint');
  // Dynamic: moving a diagonal point updates the dependent rectangle.
  rectDoc = documentModule.updateObjectParam(rectDoc, 'plane-main', rDiag.id, 'x', 4);
  const movedRectEval = evaluator.evaluateEditorDocument(buffer, rectDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(movedRectEval.errors.length, 0, movedRectEval.errors.join('\n'));
  const movedRectDiag = documentModule.findObjectEverywhere(rectDoc, 'rectDiag').object;
  const movedRectDiagBox = bboxOfObject(movedRectEval, movedRectDiag.id);
  assert.equal(Number(movedRectDiagBox.maxX.toFixed(9)), 4);

  // Ellipse command modes: centre+radii, axis endpoints+other radius, and
  // two foci+on-curve point. None of these has a left/right ambiguity.
  let ellipseDoc = documentModule.createDefaultDocument();
  ellipseDoc = commands.executeProgram(
    [
      'point 0 0 name=eCenter',
      'point -2 0 name=eA',
      'point 2 0 name=eB',
      'point -1 0 name=eF1',
      'point 1 0 name=eF2',
      'point 0 1.7320508075688772 name=eOn',
    ].join('\n'),
    ellipseDoc,
    'plane-main',
  ).document;
  const eCenter = documentModule.findObjectEverywhere(ellipseDoc, 'eCenter').object;
  const eA = documentModule.findObjectEverywhere(ellipseDoc, 'eA').object;
  const eB = documentModule.findObjectEverywhere(ellipseDoc, 'eB').object;
  const eF1 = documentModule.findObjectEverywhere(ellipseDoc, 'eF1').object;
  const eF2 = documentModule.findObjectEverywhere(ellipseDoc, 'eF2').object;
  const eOn = documentModule.findObjectEverywhere(ellipseDoc, 'eOn').object;
  ellipseDoc = commands.executeProgram(
    'ellipse 2 1 name=ellCenter',
    ellipseDoc,
    'plane-main',
    { selection: [eCenter.id] },
  ).document;
  const ellAxisOutcome = commands.executeProgram(
    'ellipse 0.5 name=ellAxis',
    ellipseDoc,
    'plane-main',
    { selection: [eA.id, eB.id] },
  );
  assert.equal(ellAxisOutcome.error, undefined, ellAxisOutcome.error);
  assert.equal(ellAxisOutcome.choices, undefined);
  ellipseDoc = ellAxisOutcome.document;
  ellipseDoc = commands.executeProgram(
    'ellipse name=ellFoci',
    ellipseDoc,
    'plane-main',
    { selection: [eF1.id, eF2.id, eOn.id] },
  ).document;
  const ellCenter = documentModule.findObjectEverywhere(ellipseDoc, 'ellCenter').object;
  const ellAxis = documentModule.findObjectEverywhere(ellipseDoc, 'ellAxis').object;
  const ellFoci = documentModule.findObjectEverywhere(ellipseDoc, 'ellFoci').object;
  const ellipseEval = evaluator.evaluateEditorDocument(buffer, ellipseDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(ellipseEval.errors.length, 0, ellipseEval.errors.join('\n'));
  const ellCenterBox = bboxOfObject(ellipseEval, ellCenter.id);
  assert.ok(Math.abs(ellCenterBox.minX + 2) < 0.03 && Math.abs(ellCenterBox.maxX - 2) < 0.03);
  assert.ok(Math.abs(ellCenterBox.minY + 1) < 0.03 && Math.abs(ellCenterBox.maxY - 1) < 0.03);
  const ellAxisBox = bboxOfObject(ellipseEval, ellAxis.id);
  assert.ok(Math.abs(ellAxisBox.minX + 2) < 0.03 && Math.abs(ellAxisBox.maxX - 2) < 0.03);
  assert.ok(Math.abs(ellAxisBox.minY + 0.5) < 0.03 && Math.abs(ellAxisBox.maxY - 0.5) < 0.03);
  const ellFociBox = bboxOfObject(ellipseEval, ellFoci.id);
  assert.ok(Math.abs(ellFociBox.minX + 2) < 0.03 && Math.abs(ellFociBox.maxX - 2) < 0.03);
  assert.ok(
    Math.abs(ellFociBox.minY + Math.sqrt(3)) < 0.03 &&
      Math.abs(ellFociBox.maxY - Math.sqrt(3)) < 0.03,
  );
  assert.equal(ellCenter.params.mode, 'centerRadii');
  assert.equal(ellAxis.params.mode, 'axisEndpoints');
  assert.equal(ellFoci.params.mode, 'fociPoint');
  const incompleteEllipse = commands.executeProgram(
    'ellipse',
    ellipseDoc,
    'plane-main',
    { selection: [eA.id, eB.id] },
  );
  assert.ok(incompleteEllipse.error && incompleteEllipse.error.includes('只选 2 点'));

  // Mirror compatibility with guides/points + center symmetry.
  let symDoc = documentModule.createDefaultDocument();
  symDoc = commands.executeProgram(
    [
      'add guide name=symSourceGuide x1=1 y1=0 x2=3 y2=0',
      'add line name=symAxis x1=0 y1=-2 x2=0 y2=2',
      'add guide name=symAxisGuide x1=0 y1=-3 x2=0 y2=3',
      'add point name=symSourcePoint x=2 y=0',
      'add point name=symCenter x=0 y=0',
      'add point name=symCircleCenter x=2 y=0',
    ].join('\n'),
    symDoc,
    'plane-main',
  ).document;
  const symSourceGuide = documentModule.findObjectEverywhere(
    symDoc,
    'symSourceGuide',
  ).object;
  const symAxis = documentModule.findObjectEverywhere(symDoc, 'symAxis').object;
  const symAxisGuide = documentModule.findObjectEverywhere(symDoc, 'symAxisGuide').object;
  const symSourcePoint = documentModule.findObjectEverywhere(symDoc, 'symSourcePoint').object;
  const symCenter = documentModule.findObjectEverywhere(symDoc, 'symCenter').object;
  const symCircleCenter = documentModule.findObjectEverywhere(symDoc, 'symCircleCenter').object;
  assert.equal(symSourceGuide.style.guide, true);
  const symGuideMirrorChoices = commands.executeProgram(
    'mirror name=symGuideMirror',
    symDoc,
    'plane-main',
    { selection: [symAxis.id, symSourceGuide.id] },
  );
  assert.equal(symGuideMirrorChoices.error, undefined, symGuideMirrorChoices.error);
  assert.equal(symGuideMirrorChoices.choices?.length, 2);
  assert.equal(
    documentModule.findObjectEverywhere(symGuideMirrorChoices.document, 'symGuideMirror'),
    undefined,
  );
  const symGuideMirrorOutcome = commands.executeProgram(
    'mirror symAxis name=symGuideMirror',
    symDoc,
    'plane-main',
    { selection: [symAxis.id, symSourceGuide.id] },
  );
  assert.equal(symGuideMirrorOutcome.error, undefined, symGuideMirrorOutcome.error);
  symDoc = symGuideMirrorOutcome.document;
  const symGuideMirror = documentModule.findObjectEverywhere(symDoc, 'symGuideMirror').object;
  assert.equal(symGuideMirror.type, 'geoMirror');
  assert.equal(symGuideMirror.style.guide, true);
  const symPointMirrorOutcome = commands.executeProgram(
    'mirror name=symMirrorPoint',
    symDoc,
    'plane-main',
    { selection: [symAxisGuide.id, symSourcePoint.id] },
  );
  assert.equal(symPointMirrorOutcome.error, undefined, symPointMirrorOutcome.error);
  assert.equal(symPointMirrorOutcome.repeatChoice, `axis:${symAxisGuide.id}`);
  symDoc = symPointMirrorOutcome.document;
  const symMirrorPoint = documentModule.findObjectEverywhere(symDoc, 'symMirrorPoint').object;
  assert.equal(symMirrorPoint.type, 'geoMirrorPoint');
  const symCentralPointChoices = commands.executeProgram(
    'central name=symCentralPoint',
    symDoc,
    'plane-main',
    { selection: [symCenter.id, symSourcePoint.id] },
  );
  assert.equal(symCentralPointChoices.error, undefined, symCentralPointChoices.error);
  assert.equal(symCentralPointChoices.choices?.length, 2);
  assert.equal(
    documentModule.findObjectEverywhere(symCentralPointChoices.document, 'symCentralPoint'),
    undefined,
  );
  const symCentralPointOutcome = commands.executeProgram(
    'central name=symCentralPoint',
    symDoc,
    'plane-main',
    { selection: [symCenter.id, symSourcePoint.id], choice: `center:${symCenter.id}` },
  );
  assert.equal(symCentralPointOutcome.error, undefined, symCentralPointOutcome.error);
  assert.equal(symCentralPointOutcome.repeatChoice, `center:${symCenter.id}`);
  symDoc = symCentralPointOutcome.document;
  const symCentralPoint = documentModule.findObjectEverywhere(symDoc, 'symCentralPoint').object;
  assert.equal(symCentralPoint.type, 'geoCentralMirrorPoint');
  const symCircleOutcome = commands.executeProgram(
    'circle 1 name=symCircle',
    symDoc,
    'plane-main',
    { selection: [symCircleCenter.id] },
  );
  assert.equal(symCircleOutcome.error, undefined, symCircleOutcome.error);
  symDoc = symCircleOutcome.document;
  const symCircle = documentModule.findObjectEverywhere(symDoc, 'symCircle').object;
  const symCircleMirrorOutcome = commands.executeProgram(
    'central name=symCircleMirror',
    symDoc,
    'plane-main',
    { selection: [symCenter.id, symCircle.id] },
  );
  assert.equal(symCircleMirrorOutcome.error, undefined, symCircleMirrorOutcome.error);
  symDoc = symCircleMirrorOutcome.document;
  const symCircleMirror = documentModule.findObjectEverywhere(symDoc, 'symCircleMirror').object;
  assert.equal(symCircleMirror.type, 'geoCentralMirror');
  const symCentralGuideOutcome = commands.executeProgram(
    'central name=symCentralGuide',
    symDoc,
    'plane-main',
    { selection: [symCenter.id, symSourceGuide.id] },
  );
  assert.equal(symCentralGuideOutcome.error, undefined, symCentralGuideOutcome.error);
  symDoc = symCentralGuideOutcome.document;
  const symCentralGuideObject = documentModule.findObjectEverywhere(
    symDoc,
    'symCentralGuide',
  ).object;
  assert.equal(symCentralGuideObject.style.guide, true);

  let symEval = evaluator.evaluateEditorDocument(buffer, symDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(symEval.errors.length, 0, symEval.errors.join('\n'));
  let symPlane = symEval.planeData.get('plane-main');
  assert.ok(
    symPlane.renderStrokesByObject.get(symGuideMirror.id).length >= 2,
    'mirrored guide should split at reflected point coordinates',
  );
  assert.ok(
    symPlane.renderStrokesByObject.get(symCentralGuideObject.id).length >= 2,
    'center-symmetric guide should split at reflected point coordinates',
  );
  const symMirrorPointCoord = symPlane.pointCoordsByObject.get(symMirrorPoint.id);
  assert.ok(symMirrorPointCoord);
  assert.ok(Math.abs(symMirrorPointCoord[0] + 2) < 1e-9);
  const symCentralPointCoord = symPlane.pointCoordsByObject.get(symCentralPoint.id);
  assert.ok(symCentralPointCoord);
  assert.ok(Math.abs(symCentralPointCoord[0] + 2) < 1e-9);
  let symCircleMirrorAnalytic = symPlane.analyticByObject
    .get(symCircleMirror.id)
    .find((curve) => curve.kind === 'circle');
  assert.ok(symCircleMirrorAnalytic);
  assert.ok(Math.abs(symCircleMirrorAnalytic.center[0] + 2) < 1e-9);
  assert.ok(Math.abs(symCircleMirrorAnalytic.radius - 1) < 1e-9);

  // Moving the source updates both line-mirror and center-symmetry results.
  symDoc = documentModule.updateObjectParam(symDoc, 'plane-main', symSourcePoint.id, 'x', 3);
  symEval = evaluator.evaluateEditorDocument(buffer, symDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(symEval.errors.length, 0, symEval.errors.join('\n'));
  symPlane = symEval.planeData.get('plane-main');
  const movedMirror = symPlane.pointCoordsByObject.get(symMirrorPoint.id);
  const movedCentral = symPlane.pointCoordsByObject.get(symCentralPoint.id);
  assert.ok(movedMirror && Math.abs(movedMirror[0] + 3) < 1e-9);
  assert.ok(movedCentral && Math.abs(movedCentral[0] + 3) < 1e-9);

  // Plane from a line + point: the line is the dihedral hinge, the origin is
  // the foot from the selected point to the line, and the default angle is 90°.
  let planeDoc = documentModule.createDefaultDocument();
  planeDoc = commands.executeProgram(
    [
      'point -1 0 name=plA',
      'point 1 0 name=plB',
      'point 0.5 0 name=plOn',
      'point 0.5 2 name=plOff',
    ].join('\n'),
    planeDoc,
    'plane-main',
  ).document;
  const plA = documentModule.findObjectEverywhere(planeDoc, 'plA').object;
  const plB = documentModule.findObjectEverywhere(planeDoc, 'plB').object;
  const plOn = documentModule.findObjectEverywhere(planeDoc, 'plOn').object;
  const plOff = documentModule.findObjectEverywhere(planeDoc, 'plOff').object;
  const plLineOutcome = commands.executeProgram(
    'line name=plLine',
    planeDoc,
    'plane-main',
    { selection: [plA.id, plB.id] },
  );
  assert.equal(plLineOutcome.error, undefined, plLineOutcome.error);
  planeDoc = plLineOutcome.document;
  const plLine = documentModule.findObjectEverywhere(planeDoc, 'plLine').object;
  const fromDefaultOutcome = commands.executeProgram(
    'plane from',
    planeDoc,
    'plane-main',
    { selection: [plLine.id, plOn.id] },
  );
  assert.equal(fromDefaultOutcome.error, undefined, fromDefaultOutcome.error);
  assert.equal(fromDefaultOutcome.document.planes.length, 2);
  const newPlaneDefault = fromDefaultOutcome.document.planes[1];
  assert.equal(fromDefaultOutcome.activePlaneId, newPlaneDefault.id);
  assert.deepEqual(
    newPlaneDefault.origin.map((value) => Number(value.toFixed(9))),
    [0.5, 0, 0],
  );
  const defaultFrame = planeFrame.getPlaneFrame(newPlaneDefault);
  assert.ok(Math.abs(defaultFrame.rx - 1) < 1e-9);
  assert.ok(Math.abs(defaultFrame.ry) < 1e-9);
  assert.ok(Math.abs(defaultFrame.rz) < 1e-9);
  assert.ok(Math.abs(defaultFrame.nx) < 1e-9);
  assert.ok(Math.abs(defaultFrame.ny + 1) < 1e-9);
  assert.ok(Math.abs(defaultFrame.nz) < 1e-9);
  // Hinge guide copies were replaced by auto plane-intersection objects,
  // created in the app layer via syncPlaneIntersections.
  assert.equal(
    newPlaneDefault.objects.some((object) => object.type === 'guide'),
    false,
  );
  const syncedDefault = planeIntersections.syncPlaneIntersections(fromDefaultOutcome.document);
  const newPlaneSynced = syncedDefault.planes[1];
  const defaultIntersection = newPlaneSynced.objects.find(
    (object) => object.type === 'planeIntersection',
  );
  assert.ok(defaultIntersection);
  assert.equal(defaultIntersection.params.planeA, 'plane-main');
  assert.equal(defaultIntersection.params.planeB, newPlaneDefault.id);
  assert.equal(defaultIntersection.style.color, '#ff4d4f');
  assert.equal(defaultIntersection.style.guide, false);

  // Off-line point: center must be the foot, not the point itself.
  const fromOffOutcome = commands.executeProgram(
    'plane from',
    planeDoc,
    'plane-main',
    { selection: [plLine.id, plOff.id] },
  );
  assert.equal(fromOffOutcome.error, undefined, fromOffOutcome.error);
  assert.deepEqual(
    fromOffOutcome.document.planes[1].origin.map((value) => Number(value.toFixed(9))),
    [0.5, 0, 0],
  );
  // Reversed selection order still finds one point and one line.
  const fromReversedOutcome = commands.executeProgram(
    'plane from 45',
    planeDoc,
    'plane-main',
    { selection: [plOff.id, plLine.id] },
  );
  assert.equal(fromReversedOutcome.error, undefined, fromReversedOutcome.error);
  const customFrame = planeFrame.getPlaneFrame(fromReversedOutcome.document.planes[1]);
  const baseFrame = planeFrame.getPlaneFrame(planeDoc.planes[0]);
  const normalDot =
    customFrame.nx * baseFrame.nx + customFrame.ny * baseFrame.ny + customFrame.nz * baseFrame.nz;
  assert.ok(Math.abs(normalDot - Math.cos(Math.PI / 4)) < 1e-6);
  // Explicit references work without selection.
  const explicitOutcome = commands.executeProgram(
    'plane from plLine plOff 30',
    planeDoc,
    'plane-main',
  );
  assert.equal(explicitOutcome.error, undefined, explicitOutcome.error);
  const explicitFrame = planeFrame.getPlaneFrame(explicitOutcome.document.planes[1]);
  const explicitDot =
    explicitFrame.nx * baseFrame.nx + explicitFrame.ny * baseFrame.ny + explicitFrame.nz * baseFrame.nz;
  assert.ok(Math.abs(explicitDot - Math.cos(Math.PI / 6)) < 1e-6);
  assert.deepEqual(
    explicitOutcome.document.planes[1].origin.map((value) => Number(value.toFixed(9))),
    [0.5, 0, 0],
  );

  // Rotation: one copy and full-orbit rotational symmetry.
  let rotDoc = documentModule.createDefaultDocument();
  rotDoc = commands.executeProgram(
    ['point 0 0 name=rotC', 'point 2 0 name=rotP', 'point 1 0 name=rotS1', 'point 2 0 name=rotS2'].join('\n'),
    documentModule.createDefaultDocument(),
    'plane-main',
  ).document;
  const rotC = documentModule.findObjectEverywhere(rotDoc, 'rotC').object;
  const rotP = documentModule.findObjectEverywhere(rotDoc, 'rotP').object;
  const rotS1 = documentModule.findObjectEverywhere(rotDoc, 'rotS1').object;
  const rotS2 = documentModule.findObjectEverywhere(rotDoc, 'rotS2').object;
  const rotSegCreate = commands.executeProgram(
    'segment name=rotSeg',
    rotDoc,
    'plane-main',
    { selection: [rotS1.id, rotS2.id] },
  );
  assert.equal(rotSegCreate.error, undefined, rotSegCreate.error);
  rotDoc = rotSegCreate.document;
  const rotSeg = documentModule.findObjectEverywhere(rotDoc, 'rotSeg').object;
  // Single point rotation with an explicit center (center not selected).
  const rotPointOutcome = commands.executeProgram(
    'rotate rotC 90 name=rotP90',
    rotDoc,
    'plane-main',
    { selection: [rotP.id] },
  );
  assert.equal(rotPointOutcome.error, undefined, rotPointOutcome.error);
  assert.equal(rotPointOutcome.repeatChoice, undefined);
  rotDoc = rotPointOutcome.document;
  const rotP90 = documentModule.findObjectEverywhere(rotDoc, 'rotP90').object;
  assert.equal(rotP90.type, 'geoRotatePoint');
  // Single non-point rotation with automatic unique center.
  const rotSegOutcome = commands.executeProgram(
    'rotate 90 name=rotSeg90',
    rotDoc,
    'plane-main',
    { selection: [rotC.id, rotSeg.id] },
  );
  assert.equal(rotSegOutcome.error, undefined, rotSegOutcome.error);
  assert.equal(rotSegOutcome.repeatChoice, `center:${rotC.id}`);
  rotDoc = rotSegOutcome.document;
  const rotSeg90 = documentModule.findObjectEverywhere(rotDoc, 'rotSeg90').object;
  assert.equal(rotSeg90.type, 'geoRotate');
  // Full orbit for a point (explicit center, angle 90° → 3 copies).
  const orbitPointOutcome = commands.executeProgram(
    'rotatesym rotC 90',
    rotDoc,
    'plane-main',
    { selection: [rotP.id] },
  );
  assert.equal(orbitPointOutcome.error, undefined, orbitPointOutcome.error);
  assert.equal(orbitPointOutcome.repeatChoice, undefined);
  assert.equal(orbitPointOutcome.createdObjects?.length, 3);
  rotDoc = orbitPointOutcome.document;
  for (const entry of orbitPointOutcome.createdObjects) {
    const object = documentModule.findObjectEverywhere(rotDoc, entry.objectId).object;
    assert.equal(object.type, 'geoRotationalSymmetryPoint');
  }
  // Full orbit for a non-point source with automatic unique center.
  const orbitSegOutcome = commands.executeProgram(
    'rotatesym 90',
    rotDoc,
    'plane-main',
    { selection: [rotC.id, rotSeg.id] },
  );
  assert.equal(orbitSegOutcome.error, undefined, orbitSegOutcome.error);
  assert.equal(orbitSegOutcome.repeatChoice, `center:${rotC.id}`);
  assert.equal(orbitSegOutcome.createdObjects?.length, 3);
  rotDoc = orbitSegOutcome.document;
  for (const entry of orbitSegOutcome.createdObjects) {
    const object = documentModule.findObjectEverywhere(rotDoc, entry.objectId).object;
    assert.equal(object.type, 'geoRotationalSymmetry');
  }
  // A chooser is required when the center is ambiguous (two selected points).
  const rotateChoices = commands.executeProgram(
    'rotate 90',
    rotDoc,
    'plane-main',
    { selection: [rotC.id, rotP.id] },
  );
  assert.equal(rotateChoices.error, undefined, rotateChoices.error);
  assert.equal(rotateChoices.choices?.length, 2);
  assert.equal(
    documentModule.findObjectEverywhere(rotateChoices.document, 'rotate'),
    undefined,
  );
  const rotateChoiceResolved = commands.executeProgram(
    'rotate 90',
    rotDoc,
    'plane-main',
    { selection: [rotC.id, rotP.id], choice: `center:${rotC.id}` },
  );
  assert.equal(rotateChoiceResolved.error, undefined, rotateChoiceResolved.error);
  assert.equal(rotateChoiceResolved.repeatChoice, `center:${rotC.id}`);
  // Full-orbit angles must divide 360°.
  const badOrbit = commands.executeProgram(
    'rotatesym 100',
    rotDoc,
    'plane-main',
    { selection: [rotC.id, rotSeg.id] },
  );
  assert.ok(badOrbit.error && badOrbit.error.includes('整除 360'));
  // Evaluate all rotation objects and verify coordinates/analytic transforms.
  let rotEval = evaluator.evaluateEditorDocument(buffer, rotDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(rotEval.errors.length, 0, rotEval.errors.join('\n'));
  let rotPlane = rotEval.planeData.get('plane-main');
  const rotP90Coord = rotPlane.pointCoordsByObject.get(rotP90.id);
  assert.ok(rotP90Coord);
  assert.ok(Math.abs(rotP90Coord[0]) < 1e-9 && Math.abs(rotP90Coord[1] - 2) < 1e-9);
  const rotSeg90Line = rotPlane.analyticByObject
    .get(rotSeg90.id)
    .find((curve) => curve.kind === 'line');
  assert.ok(Math.abs(rotSeg90Line.origin[0]) < 1e-9);
  assert.ok(Math.abs(rotSeg90Line.origin[1] - 1) < 1e-9);
  assert.ok(Math.abs(rotSeg90Line.direction[0]) < 1e-9);
  assert.ok(Math.abs(rotSeg90Line.direction[1] - 1) < 1e-9);
  assert.ok(Math.abs(rotSeg90Line.tMax - 1) < 1e-9);
  const orbitPointCoords = orbitPointOutcome.createdObjects.map((entry) =>
    rotPlane.pointCoordsByObject.get(entry.objectId),
  );
  assert.ok(orbitPointCoords.every(Boolean));
  const orbitPointSet = new Set(
    orbitPointCoords.map((coord) => `${Number(coord[0].toFixed(9))},${Number(coord[1].toFixed(9))}`),
  );
  assert.ok(orbitPointSet.has('0,2'));
  assert.ok(orbitPointSet.has('-2,0'));
  assert.ok(orbitPointSet.has('0,-2'));
  const orbitSegOrigins = orbitSegOutcome.createdObjects.map((entry) => {
    const line = rotPlane.analyticByObject
      .get(entry.objectId)
      .find((curve) => curve.kind === 'line');
    return `${Number(line.origin[0].toFixed(9))},${Number(line.origin[1].toFixed(9))}`;
  });
  assert.ok(orbitSegOrigins.includes('0,1'));
  assert.ok(orbitSegOrigins.includes('-1,0'));
  assert.ok(orbitSegOrigins.includes('0,-1'));
  // Dynamic updates and the editable single-rotation angle.
  rotDoc = documentModule.updateObjectParam(rotDoc, 'plane-main', rotP.id, 'x', 3);
  rotDoc = documentModule.updateObjectParam(rotDoc, 'plane-main', rotP90.id, 'angleDeg', 180);
  rotEval = evaluator.evaluateEditorDocument(buffer, rotDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
  });
  assert.equal(rotEval.errors.length, 0, rotEval.errors.join('\n'));
  rotPlane = rotEval.planeData.get('plane-main');
  const movedRotP90 = rotPlane.pointCoordsByObject.get(rotP90.id);
  assert.ok(movedRotP90);
  assert.ok(Math.abs(movedRotP90[0] + 3) < 1e-9);
  assert.ok(Math.abs(movedRotP90[1]) < 1e-9);
  const movedOrbit = orbitPointOutcome.createdObjects.map((entry) =>
    rotPlane.pointCoordsByObject.get(entry.objectId),
  );
  assert.ok(movedOrbit.some((coord) => Math.abs(coord[0]) < 1e-9 && Math.abs(coord[1] - 3) < 1e-9));

  // Per-plane object names: duplicates across planes are allowed. `select`,
  // `object add`, style commands and canonical copy scripts form a replayable
  // command layer.
  let replayDoc = documentModule.createDefaultDocument();
  replayDoc = commands.executeProgram(
    [
      'point 0 0 name=replayA',
      'point 2 0 name=replayB',
      'add guide name=replayAxis x1=0 y1=0 x2=0 y2=2',
    ].join('\n'),
    replayDoc,
    'plane-main',
  ).document;
  const replayA = documentModule.findObjectEverywhere(replayDoc, 'replayA').object;
  const replayB = documentModule.findObjectEverywhere(replayDoc, 'replayB').object;
  const replayCircleOutcome = commands.executeProgram(
    'select replayA replayB\ncircle 1.2 left name=replayCircle',
    replayDoc,
    'plane-main',
  );
  assert.equal(replayCircleOutcome.error, undefined, replayCircleOutcome.error);
  replayDoc = replayCircleOutcome.document;
  const replayCircle = documentModule.findObjectEverywhere(replayDoc, 'replayCircle').object;
  assert.equal(replayCircle.type, 'geoCircle');
  assert.equal(documentModule.findObjectEverywhere(replayDoc, 'replayA').object.id, replayA.id);
  assert.equal(documentModule.findObjectEverywhere(replayDoc, 'replayB').object.id, replayB.id);
  const replayStyleOutcome = commands.executeProgram(
    [
      'style replayCircle color=#ff8800 glow=0.5 width=1.3 opacity=0.9 guide=false',
      'segstyle replayCircle 0 color=#00ffff width=1.8',
    ].join('\n'),
    replayDoc,
    'plane-main',
  );
  assert.equal(replayStyleOutcome.error, undefined, replayStyleOutcome.error);
  replayDoc = replayStyleOutcome.document;

  replayDoc = commands.executeProgram(
    'plane add name=replayTarget',
    replayDoc,
    'plane-main',
  ).document;
  const replayTargetPlane = replayDoc.planes.find((plane) => plane.name === 'replayTarget');
  assert.ok(replayTargetPlane);
  const replayTargetId = replayTargetPlane.id;
  // Same names in another plane are legal; resolution is plane-local.
  const duplicateNames = commands.executeProgram(
    ['point 0 0 name=replayA', 'point 1 0 name=replayB'].join('\n'),
    replayDoc,
    replayTargetId,
  );
  assert.equal(duplicateNames.error, undefined, duplicateNames.error);
  replayDoc = duplicateNames.document;
  assert.ok(documentModule.getPlane(replayDoc, 'plane-main').objects.some((o) => o.name === 'replayA'));
  assert.ok(documentModule.getPlane(replayDoc, replayTargetId).objects.some((o) => o.name === 'replayA'));
  // An explicit `add` with a duplicate name in the SAME plane must still fail.
  const samePlaneName = commands.executeProgram(
    'add point name=replayA',
    replayDoc,
    'plane-main',
  );
  assert.ok(samePlaneName.error && samePlaneName.error.includes('已存在'));

  const objectAddOutcome = commands.executeProgram(
    [
      'select replayA replayB',
      'object add type=geoCircle name=replayCopy a=@replayA b=@replayB mode=through2Radius radius=1.2 side=1',
      'style replayCopy color=#00ff00 width=1.5 glow=0.4 opacity=0.8 guide=false',
      'segstyle replayCopy 0 color=#ff00ff',
      'clearseg replayCopy 0',
    ].join('\n'),
    replayDoc,
    replayTargetId,
  );
  assert.equal(objectAddOutcome.error, undefined, objectAddOutcome.error);
  replayDoc = objectAddOutcome.document;
  const replayCopy = documentModule.findObjectEverywhere(replayDoc, 'replayCopy').object;
  assert.equal(replayCopy.type, 'geoCircle');
  assert.equal(replayCopy.style.color, '#00ff00');
  assert.equal(replayCopy.style.width, 1.5);
  assert.equal(replayCopy.params.radius, 1.2);
  assert.equal(replayCopy.params.side, 1);
  assert.deepEqual(replayCopy.strokeStyles, {});
  const targetAInReplay = documentModule.getPlane(replayDoc, replayTargetId).objects.find(
    (object) => object.name === 'replayA',
  );
  assert.equal(replayCopy.params.a, targetAInReplay.id);
  // The source plane still has its own replayA/replayCircle.
  assert.ok(documentModule.getPlane(replayDoc, 'plane-main').objects.some((o) => o.name === 'replayCircle'));

  // Canonical copy of a dependency closure into an empty plane keeps names and
  // remaps references to the copies.
  replayDoc = commands.executeProgram(
    'plane add name=replayPaste',
    replayDoc,
    'plane-main',
  ).document;
  const replayPastePlane = replayDoc.planes.find((plane) => plane.name === 'replayPaste');
  const collected = commandScript.collectCopyBundle(replayDoc, 'plane-main', [replayCircle.id]);
  assert.equal(collected.error, undefined, collected.error);
  assert.equal(collected.bundle.objects.length, 3);
  const serialized = commandScript.serializeCopyBundle(collected.bundle, {
    targetObjectNames: commandScript.targetObjectNames(replayDoc, replayPastePlane.id),
    targetGroupNames: commandScript.targetGroupNames(replayDoc, replayPastePlane.id),
  });
  assert.ok(serialized.commands.includes('object add type=geoCircle name=replayCircle'));
  const pasteOutcome = commands.executeProgram(serialized.commands, replayDoc, replayPastePlane.id);
  assert.equal(pasteOutcome.error, undefined, pasteOutcome.error);
  replayDoc = pasteOutcome.document;
  const pastedPlane = documentModule.getPlane(replayDoc, replayPastePlane.id);
  assert.deepEqual(
    pastedPlane.objects.map((object) => object.name).sort(),
    ['replayA', 'replayB', 'replayCircle'],
  );
  const pastedCircle = pastedPlane.objects.find((object) => object.name === 'replayCircle');
  const pastedA = pastedPlane.objects.find((object) => object.name === 'replayA');
  assert.notEqual(pastedA.id, replayA.id);
  assert.equal(pastedCircle.params.a, pastedA.id);
  assert.equal(pastedCircle.style.color, '#ff8800');
  assert.equal(pastedCircle.style.glow, 0.5);
  assert.equal(pastedCircle.strokeStyles['0'].color, '#00ffff');
  assert.equal(pastedCircle.strokeStyles['0'].width, 1.8);
  const replayEval = evaluator.evaluateEditorDocument(buffer, replayDoc, {
    mode: '3d',
    activePlaneId: replayPastePlane.id,
    selectedStrokes: [],
  });
  assert.equal(replayEval.errors.length, 0, replayEval.errors.join('\n'));
  const pastedAnalytic = replayEval.planeData
    .get(replayPastePlane.id)
    .analyticByObject.get(pastedCircle.id)
    .find((curve) => curve.kind === 'circle');
  assert.ok(pastedAnalytic);
  assert.ok(Math.abs(pastedAnalytic.radius - 1.2) < 1e-9);

  // Same-plane paste renames the copied closure and remaps references.
  const samePlaneSerialized = commandScript.serializeCopyBundle(collected.bundle, {
    targetObjectNames: commandScript.targetObjectNames(replayDoc, 'plane-main'),
    targetGroupNames: commandScript.targetGroupNames(replayDoc, 'plane-main'),
  });
  assert.ok(samePlaneSerialized.commands.includes('name=replayCircle_copy'));
  assert.ok(samePlaneSerialized.commands.includes('@replayA_copy'));
  const samePasteOutcome = commands.executeProgram(
    samePlaneSerialized.commands,
    replayDoc,
    'plane-main',
  );
  assert.equal(samePasteOutcome.error, undefined, samePasteOutcome.error);
  replayDoc = samePasteOutcome.document;
  const mainPlaneAfterPaste = documentModule.getPlane(replayDoc, 'plane-main');
  const copiedCircle = mainPlaneAfterPaste.objects.find((object) => object.name === 'replayCircle_copy');
  const copiedA = mainPlaneAfterPaste.objects.find((object) => object.name === 'replayA_copy');
  assert.ok(copiedCircle && copiedA);
  assert.equal(copiedCircle.params.a, copiedA.id);
  assert.notEqual(copiedA.id, replayA.id);

  // Copying an entire plane as a new plane (including its transform and all
  // objects) is a self-contained command script.
  const wholePlaneCopy = commandScript.buildNewPlaneCopyScript(replayDoc, 'plane-main');
  assert.ok(wholePlaneCopy.commands.startsWith('plane add name='));
  assert.ok(wholePlaneCopy.commands.includes('object add type=geoCircle name=replayCircle'));
  const wholeCopyOutcome = commands.executeProgram(
    wholePlaneCopy.commands,
    replayDoc,
    'plane-main',
  );
  assert.equal(wholeCopyOutcome.error, undefined, wholeCopyOutcome.error);
  replayDoc = wholeCopyOutcome.document;
  const newCopiedPlane = replayDoc.planes.find((plane) => plane.id === wholeCopyOutcome.activePlaneId);
  assert.ok(newCopiedPlane);
  assert.notEqual(newCopiedPlane.id, 'plane-main');
  assert.ok(newCopiedPlane.objects.some((object) => object.name === 'replayCircle_copy'));

  // Copying a group member brings the whole group and its transform along.
  let groupCopyDoc = documentModule.createDefaultDocument();
  groupCopyDoc = commands.executeProgram(
    [
      'add point name=grpA x=-1 y=0',
      'add point name=grpB x=1 y=0',
      'group add grpA grpB name=grpPair',
      'group set grpPair offsetX=0.5 offsetY=-0.25 rotationDeg=30 scale=1.4',
    ].join('\n'),
    groupCopyDoc,
    'plane-main',
  ).document;
  groupCopyDoc = commands.executeProgram('plane add name=grpTarget', groupCopyDoc, 'plane-main').document;
  const grpTargetPlane = groupCopyDoc.planes.find((plane) => plane.name === 'grpTarget');
  const grpA = documentModule.findObjectEverywhere(groupCopyDoc, 'grpA').object;
  const grpBundle = commandScript.collectCopyBundle(groupCopyDoc, 'plane-main', [grpA.id]);
  assert.equal(grpBundle.error, undefined, grpBundle.error);
  assert.equal(grpBundle.bundle.objects.length, 2);
  assert.equal(grpBundle.bundle.groups.length, 1);
  const grpSerialized = commandScript.serializeCopyBundle(grpBundle.bundle, {
    targetObjectNames: commandScript.targetObjectNames(groupCopyDoc, grpTargetPlane.id),
    targetGroupNames: commandScript.targetGroupNames(groupCopyDoc, grpTargetPlane.id),
  });
  assert.ok(grpSerialized.commands.includes('group add grpA grpB name=grpPair'));
  assert.ok(grpSerialized.commands.includes('rotationDeg=30'));
  const grpPaste = commands.executeProgram(grpSerialized.commands, groupCopyDoc, grpTargetPlane.id);
  assert.equal(grpPaste.error, undefined, grpPaste.error);
  groupCopyDoc = grpPaste.document;
  const grpTarget = documentModule.getPlane(groupCopyDoc, grpTargetPlane.id);
  assert.equal(grpTarget.groups.length, 1);
  const grpTargetGroup = grpTarget.groups[0];
  assert.equal(grpTargetGroup.objectIds.length, 2);
  assert.equal(grpTargetGroup.offsetX, 0.5);
  assert.equal(grpTargetGroup.offsetY, -0.25);
  assert.equal(grpTargetGroup.rotationDeg, 30);
  assert.equal(grpTargetGroup.scale, 1.4);
  assert.ok(grpTarget.objects.some((object) => object.name === 'grpA'));
  assert.ok(grpTarget.objects.some((object) => object.name === 'grpB'));

  // Plane intersections: all intersecting pairs get one red, non-guide line
  // object; guide lines are hidden from preview; parallel/coincident pairs do
  // not get lines.
  let intersectionDoc = documentModule.createDefaultDocument();
  intersectionDoc = commands.executeProgram(
    ['plane add name=intP2 yaw=60', 'plane add name=intP3 tilt=60'].join('\n'),
    intersectionDoc,
    'plane-main',
  ).document;
  intersectionDoc = planeIntersections.syncPlaneIntersections(intersectionDoc);
  const intersectionObjects = intersectionDoc.planes.flatMap((plane) =>
    plane.objects.filter((object) => object.type === 'planeIntersection'),
  );
  assert.equal(intersectionObjects.length, 3);
  for (const line of intersectionObjects) {
    assert.equal(line.style.color, '#ff4d4f');
    assert.equal(line.style.guide, false);
  }
  const guideLine = intersectionObjects[0];
  const guideOwner = intersectionDoc.planes.find((plane) =>
    plane.objects.some((object) => object.id === guideLine.id),
  );
  let guideDoc = documentModule.setObjectStyle(
    intersectionDoc,
    guideOwner.id,
    guideLine.id,
    { guide: true },
  );
  const guideEval = evaluator.evaluateEditorDocument(buffer, guideDoc, {
    mode: '3d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    includeGuides: true,
  });
  assert.equal(guideEval.errors.length, 0, guideEval.errors.join('\n'));
  const visibleIntersectionPicks = guideEval.pickSegments.filter((segment) =>
    intersectionObjects.some((line) => line.id === segment.objectId),
  );
  assert.equal(visibleIntersectionPicks.length, 3);
  const previewEval = evaluator.evaluateEditorDocument(buffer, guideDoc, {
    mode: '3d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    includeGuides: false,
  });
  assert.equal(previewEval.errors.length, 0, previewEval.errors.join('\n'));
  const previewPicks = previewEval.pickSegments.filter((segment) =>
    intersectionObjects.some((line) => line.id === segment.objectId),
  );
  assert.equal(previewPicks.length, 2);
  assert.equal(previewPicks.some((segment) => segment.objectId === guideLine.id), false);

  let parallelDoc = documentModule.createDefaultDocument();
  parallelDoc = commands.executeProgram(
    ['plane add name=parA x=0 y=0 z=2', 'plane add name=parB x=0 y=0 z=-2'].join('\n'),
    parallelDoc,
    'plane-main',
  ).document;
  parallelDoc = planeIntersections.syncPlaneIntersections(parallelDoc);
  assert.equal(
    parallelDoc.planes.flatMap((plane) =>
      plane.objects.filter((object) => object.type === 'planeIntersection'),
    ).length,
    0,
  );
  let coincidentDoc = documentModule.createDefaultDocument();
  coincidentDoc = commands.executeProgram(
    'plane add name=coinA',
    coincidentDoc,
    'plane-main',
  ).document;
  coincidentDoc = planeIntersections.syncPlaneIntersections(coincidentDoc);
  assert.equal(
    coincidentDoc.planes.flatMap((plane) =>
      plane.objects.filter((object) => object.type === 'planeIntersection'),
    ).length,
    0,
  );

  // --- Timeline program, fx parameter expressions and time-driven geometry ---
  assert.equal(initial.timeline.duration, 10);
  assert.equal(initial.timeline.loop, false);
  assert.equal(initial.timeline.speed, 1);
  assert.equal(initial.timeline.program, '');

  let timelineDoc = documentModule.createDefaultDocument();
  let timelineOutcome = commands.executeProgram(
    'timeline set duration=6 loop=false speed=2',
    timelineDoc,
    'plane-main',
  );
  assert.equal(timelineOutcome.error, undefined, timelineOutcome.error);
  timelineDoc = timelineOutcome.document;
  assert.equal(timelineDoc.timeline.duration, 6);
  assert.equal(timelineDoc.timeline.speed, 2);
  const badTimelineSet = commands.executeProgram(
    'timeline set duration=-1',
    timelineDoc,
    'plane-main',
  );
  assert.ok(badTimelineSet.error);
  const badTimelineLoop = commands.executeProgram(
    'timeline set loop=maybe',
    timelineDoc,
    'plane-main',
  );
  assert.ok(badTimelineLoop.error);

  const timelineProgram = [
    '# "quoted" comment stays safe in the encoded command',
    'amp = 0.4 + 0.3 * sin(time)',
    'if time > 3 {',
    '  amp = 1.2',
    '}',
    'phase = amp * 0.5',
  ].join('\n');
  timelineOutcome = commands.executeProgram(
    timelineModule.formatTimelineProgramCommand(timelineProgram),
    timelineDoc,
    'plane-main',
  );
  assert.equal(timelineOutcome.error, undefined, timelineOutcome.error);
  timelineDoc = timelineOutcome.document;
  assert.equal(timelineDoc.timeline.program, timelineProgram);
  const timelineAt2 = timelineModule.evaluateTimeline(timelineDoc, 2);
  assert.equal(timelineAt2.ok, true, timelineAt2.error);
  assert.deepEqual(timelineAt2.variableNames, ['amp', 'phase']);
  const expectedAmp2 = 0.4 + 0.3 * Math.sin(2);
  assert.ok(Math.abs(timelineAt2.variables.amp - expectedAmp2) < 1e-9);
  assert.ok(Math.abs(timelineAt2.variables.phase - expectedAmp2 * 0.5) < 1e-9);
  const timelineAt4 = timelineModule.evaluateTimeline(timelineDoc, 4);
  assert.equal(timelineAt4.ok, true, timelineAt4.error);
  assert.ok(Math.abs(timelineAt4.variables.amp - 1.2) < 1e-9);
  assert.ok(
    Math.abs(timelineModule.evaluateTimeline(timelineDoc, 2).variables.amp - expectedAmp2) <
      1e-9,
    'timeline evaluation must be deterministic across runs',
  );
  const badProgramOutcome = commands.executeProgram(
    timelineModule.formatTimelineProgramCommand('if time > {'),
    timelineDoc,
    'plane-main',
  );
  assert.ok(badProgramOutcome.error, 'invalid timeline program must be rejected');
  assert.equal(badProgramOutcome.document.timeline.program, timelineProgram);

  // Free objects and fx numeric params.
  let fxProgram = commands.executeProgram(
    [
      'add circle name=tlCircle cx=0 cy=0 radius=1',
      'set tlCircle radius=amp',
      'add point name=orbit x=0 y=0',
      'set orbit x="sin(time) * 2" y=0.5',
      'add parametric name=para xExpr=amp yExpr="sin(t)" segments=32',
    ].join('\n'),
    timelineDoc,
    'plane-main',
  );
  assert.equal(fxProgram.error, undefined, fxProgram.error);
  timelineDoc = fxProgram.document;
  const tlCircle = documentModule.findObjectEverywhere(timelineDoc, 'tlCircle').object;
  const orbitPoint = documentModule.findObjectEverywhere(timelineDoc, 'orbit').object;
  const paraCurve = documentModule.findObjectEverywhere(timelineDoc, 'para').object;
  assert.equal(tlCircle.params.radius, 'amp');
  assert.equal(orbitPoint.params.x, 'sin(time) * 2');
  assert.equal(paraCurve.params.xExpr, 'amp');

  const timelineEvalAt2 = evaluator.evaluateEditorDocument(buffer, timelineDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    timelineTime: 2,
  });
  assert.equal(timelineEvalAt2.errors.length, 0, timelineEvalAt2.errors.join('\n'));
  const timelinePlaneAt2 = timelineEvalAt2.planeData.get('plane-main');
  const circleStrokeAt2 = timelinePlaneAt2.strokesByObject.get(tlCircle.id)?.[0];
  assert.ok(circleStrokeAt2);
  const circleRadiusAt2 = Math.max(
    ...circleStrokeAt2.points.map(([x, y]) => Math.hypot(x, y)),
  );
  assert.ok(Math.abs(circleRadiusAt2 - expectedAmp2) < 1e-6);
  const orbitCoordAt2 = timelinePlaneAt2.pointCoordsByObject.get(orbitPoint.id);
  assert.ok(orbitCoordAt2);
  assert.ok(Math.abs(orbitCoordAt2[0] - Math.sin(2) * 2) < 1e-9);
  assert.equal(orbitCoordAt2[1], 0.5);
  const paraStrokeAt2 = timelinePlaneAt2.strokesByObject.get(paraCurve.id)?.[0];
  assert.ok(paraStrokeAt2);
  assert.ok(Math.abs(paraStrokeAt2.points[0][0] - expectedAmp2) < 1e-9);
  assert.ok(Math.abs(paraStrokeAt2.points[0][1]) < 1e-9);

  const timelineEvalAt4 = evaluator.evaluateEditorDocument(buffer, timelineDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    timelineTime: 4,
  });
  assert.equal(timelineEvalAt4.errors.length, 0, timelineEvalAt4.errors.join('\n'));
  const timelinePlaneAt4 = timelineEvalAt4.planeData.get('plane-main');
  const circleRadiusAt4 = Math.max(
    ...(timelinePlaneAt4.strokesByObject.get(tlCircle.id)?.[0]?.points ?? [[0, 0]]).map(
      ([x, y]) => Math.hypot(x, y),
    ),
  );
  assert.ok(Math.abs(circleRadiusAt4 - 1.2) < 1e-6);
  const paraXAt4 = timelinePlaneAt4.strokesByObject.get(paraCurve.id)?.[0]?.points[0]?.[0];
  assert.ok(Math.abs(paraXAt4 - 1.2) < 1e-9);
  const orbitCoordAt4 = timelinePlaneAt4.pointCoordsByObject.get(orbitPoint.id);
  assert.ok(orbitCoordAt4);
  assert.ok(Math.abs(orbitCoordAt4[0] - Math.sin(4) * 2) < 1e-9);

  // A missing variable is a per-object evaluation error, not a crash.
  const missingVarDoc = commands.executeProgram(
    'set tlCircle radius=unknownVar',
    timelineDoc,
    'plane-main',
  ).document;
  const missingVarEval = evaluator.evaluateEditorDocument(buffer, missingVarDoc, {
    mode: '2d',
    activePlaneId: 'plane-main',
    selectedStrokes: [],
    timelineTime: 2,
  });
  assert.ok(missingVarEval.errors.some((message) => message.includes('unknownVar')));
  // The unrelated point and curve still evaluate.
  assert.ok(missingVarEval.planeData.get('plane-main').pointCoordsByObject.get(orbitPoint.id));

  // Copy/paste keeps expression-valued numeric params; the pasted object uses
  // the same timeline variables in its target plane.
  let exprCopyDoc = commands.executeProgram(
    'plane add name=exprTarget',
    timelineDoc,
    'plane-main',
  ).document;
  const exprTargetPlane = exprCopyDoc.planes.find((plane) => plane.name === 'exprTarget');
  const exprBundle = commandScript.collectCopyBundle(exprCopyDoc, 'plane-main', [tlCircle.id]);
  assert.equal(exprBundle.error, undefined, exprBundle.error);
  const exprSerialized = commandScript.serializeCopyBundle(exprBundle.bundle, {
    targetObjectNames: commandScript.targetObjectNames(exprCopyDoc, exprTargetPlane.id),
    targetGroupNames: commandScript.targetGroupNames(exprCopyDoc, exprTargetPlane.id),
  });
  assert.ok(exprSerialized.commands.includes('radius=amp'));
  const exprPaste = commands.executeProgram(
    exprSerialized.commands,
    exprCopyDoc,
    exprTargetPlane.id,
  );
  assert.equal(exprPaste.error, undefined, exprPaste.error);
  exprCopyDoc = exprPaste.document;
  const exprTarget = exprCopyDoc.planes.find((plane) => plane.id === exprTargetPlane.id);
  const exprCopiedCircle = exprTarget.objects.find((object) => object.name === tlCircle.name);
  assert.ok(exprCopiedCircle);
  assert.equal(exprCopiedCircle.params.radius, 'amp');
  const exprCopyEval = evaluator.evaluateEditorDocument(buffer, exprCopyDoc, {
    mode: '2d',
    activePlaneId: exprTargetPlane.id,
    selectedStrokes: [],
    timelineTime: 2,
  });
  assert.equal(exprCopyEval.errors.length, 0, exprCopyEval.errors.join('\n'));
  const exprCopiedRadius = Math.max(
    ...(exprCopyEval.planeData
      .get(exprTargetPlane.id)
      .strokesByObject.get(exprCopiedCircle.id)?.[0]?.points ?? [[0, 0]]).map(([x, y]) =>
      Math.hypot(x, y),
    ),
  );
  assert.ok(Math.abs(exprCopiedRadius - expectedAmp2) < 1e-6);

  // Timeline settings, program and fx params survive a project round trip.
  const timelinePayload = projectModule.serializeProject(
    timelineDoc,
    'plane-main',
    '2d',
    { zoom: 1, panX: 0, panY: 0, yawOffset: 0, elevationOffset: 0 },
  );
  const parsedTimelineProject = projectModule.parseProject(timelinePayload);
  assert.equal(parsedTimelineProject.document.timeline.duration, 6);
  assert.equal(parsedTimelineProject.document.timeline.loop, false);
  assert.equal(parsedTimelineProject.document.timeline.speed, 2);
  assert.equal(parsedTimelineProject.document.timeline.program, timelineProgram);
  const parsedCircle = documentModule.findObjectEverywhere(
    parsedTimelineProject.document,
    'tlCircle',
  ).object;
  assert.equal(parsedCircle.params.radius, 'amp');

  console.log(
    `Editor smoke OK: ${result.lineSegments} lines, ${result.pickSegments.length} pick segments, ${hinged.document.planes.length} planes, ${doc.planes[0].groups.length} group.`,
  );
} finally {
  await server.close();
}
