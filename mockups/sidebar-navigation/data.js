// Fictional content, shared by both layouts. No production data or services.
export const courses = [
  {id:'asl101', title:'ASL 101', units:[
    {id:'introductions', title:'Getting started', lessons:[
      ['introducing-yourself','Introducing yourself','video','03:24'],
      ['greetings','Everyday greetings','video','02:18'],
      ['names','Names & fingerspelling','video','04:06'],
      ['expressions','Facial expressions matter','text',null],
      ['questions','Asking your first questions','video','03:42'],
      ['conversation','Putting it together: a first conversation with a new classmate','video','05:12'],
    ], assignments:[
      ['personal-introduction','Personal introduction',4],
      ['greeting-exchange','A greeting exchange',3],
      ['name-practice','Fingerspelling check-in',3],
    ]},
    {id:'routines', title:'Daily routines', lessons:[
      ['morning','My morning routine','video','04:20'],
      ['time','Talking about time','video','03:45'],
      ['week','Days of the week','text',null],
      ['activities','Everyday activities','video','05:02'],
      ['routines-review','Daily routines: review & practice','text',null],
    ], assignments:[
      ['your-day','Tell us about your day',4],
      ['weekend','Weekend plans',3],
    ]},
    {id:'extra-practice', title:'Fingerspelling practice', lessons:[
      ['alphabet','The manual alphabet','video','06:10'],
      ['recognition','Receptive fingerspelling','video','03:12'],
      ['practice-notes','A guide to independent practice','text',null],
    ], assignments:[]},
  ]},
  {id:'asl201', title:'ASL 201', units:[
    {id:'storytelling', title:'Visual storytelling', lessons:[
      ['story-space','Setting up your signing space','video','05:36'],
      ['characters','Introducing characters','video','04:10'],
      ['role-shift','Making role shift clear','text',null],
      ['story-arc','Building a story arc','video','06:22'],
      ['story-review','Storytelling reflection','text',null],
    ], assignments:[
      ['short-story','A story from your week',4],
      ['role-practice','Two characters, one story',3],
    ]},
    {id:'portfolio', title:'Independent portfolio', lessons:[], assignments:[
      ['portfolio-one','Portfolio: first reflection',3],
      ['portfolio-two','Portfolio: looking ahead',3],
    ]},
    {id:'upcoming', title:'Upcoming unit', lessons:[], assignments:[]},
  ]},
];

const students = ['Maya Chen','Jordan Ellis','Alex Rivera','Sam Patel'];
export const lessons = [];
export const assignments = [];
export const submissions = [];
for (const course of courses) for (const unit of course.units) {
  for (const [id,title,format,duration] of unit.lessons) {
    lessons.push({id,title,format,duration,courseId:course.id,unitId:unit.id});
  }
  for (const [id,title,count] of unit.assignments) {
    assignments.push({id,title,count,courseId:course.id,unitId:unit.id});
    students.slice(0,count).forEach((name,index)=>submissions.push({
      id:`${id}-${index}`,assignmentId:id,name,courseId:course.id,unitId:unit.id,
      status:index===2?'Reviewed':'Needs review',duration:['01:42','02:08','01:56','02:21'][index],
      initials:name.split(' ').map(part=>part[0]).join(''),
    }));
  }
}
